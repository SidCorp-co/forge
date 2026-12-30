// A release batch's finish, accepted at the door and done by a job.
//
// The door checks what the database can answer and writes a finish record onto
// the run (`pipeline_runs.metadata.finish`); the job records the release on the
// agent's word and closes the roster (owner 2026-11-01): it reads no probe.
// Nothing the caller does after the door answers — hanging up included —
// changes what happens to the batch, and the verdict is read off the record
// rather than off a response that may never arrive.
//
// The record is the truth and the queue is only the wake-up. A worker owns an
// attempt by a lease it renews while it works; every write is a compare-and-set
// on the record's `version`, so a worker whose lease was taken over writes
// nothing more. A sweep wakes any attempt whose owner stopped renewing.

import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { issues, pipelineRuns } from '../db/schema.js';
import type { TransitionActor } from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { isRefusal, refusalCodeOf } from '../lib/refusal.js';
import { closeRunIfOneShot } from '../pipeline/index.js';
import { abortedError, batchAborted, rewordStoredAbort } from './abort-stamp.js';
import { assertApprovalAllowsAttempt } from './approvals.js';
import { resolveReleaseSites } from './channel.js';
import { assertEndedRunTakes } from './ended-finish.js';
import { assertFinishable, finishReleaseBatch, readReleaseRun } from './finish.js';
import {
  compareAndSet,
  type FinishRefusal,
  IN_FLIGHT,
  isInFlight,
  type ReleaseFinishRecord,
  readFinishRecord,
  stamp,
} from './finish-record.js';
import { notJudgedOf } from './record-not-judged.js';
import { RECORDED_VERIFICATION } from './recorded.js';
import { FENCE_LOST, fenceLost, reasonOf, refuseRelease } from './refuse.js';
import { admitSiteRecord, type SiteRecord } from './release-sites.js';
import { oweReleaseTag } from './release-tag.js';
import { recordObservedShippedCommit } from './shipped-commit.js';

/** How long a worker's claim on an attempt stands without a renewal. */
const FINISH_LEASE_MS = 120_000;
const HEARTBEAT_MS = 30_000;
/** An accepted attempt no worker took in this long was never woken, so the sweep wakes it. */
const FINISH_UNTAKEN_MS = 60_000;

const RELEASE_FINISH_QUEUE = 'release-batch-finish';

export { isInFlight, type ReleaseFinishRecord, readFinishRecord } from './finish-record.js';

// ── The door ────────────────────────────────────────────────────────────────

interface AcceptFinishOptions {
  /** A commit the agent carries as evidence; kept on the record, never compared or checked. */
  commit?: string | undefined;
  /**
   * Each production site the agent watched go live, with what its own runtime verification read it
   * serving (ISS-1077). Required on a production of several sites; a production of one may leave it out.
   */
  sites?: SiteRecord[] | undefined;
  note?: string | undefined;
}

interface AcceptFinishResult {
  runId: string;
  finish: ReleaseFinishRecord;
  /** True when this call started the attempt; false when it answered one already standing. */
  started: boolean;
}

type Enqueue = (runId: string) => Promise<void>;

/**
 * Take a finish: refuse what the database can refuse, write the attempt, wake
 * the job, and answer. Its cost is a handful of reads and one write whatever
 * the roster holds.
 */
export async function acceptReleaseBatchFinish(
  runId: string,
  actor: TransitionActor,
  options: AcceptFinishOptions = {},
  enqueue: Enqueue = enqueueReleaseBatchFinish,
): Promise<AcceptFinishResult> {
  const commit = options.commit?.trim().toLowerCase() || null;

  for (let round = 0; round < 3; round++) {
    const run = await readReleaseRun(runId);
    if (!run) throw new Error(`release batch ${runId} not found`);
    // Before any record is answered: an aborted batch answers as aborted whatever its last
    // attempt wrote, so a record cannot stand in for the abort.
    if (batchAborted(run)) throw await abortedError(runId);
    const sent = { commit, note: options.note, sites: options.sites };
    if (await assertEndedRunTakes(runId, run, sent, actor)) continue;
    const current = readFinishRecord(run.metadata);

    if (current && isInFlight(current)) {
      if (current.commit !== commit) {
        throw refuseRelease(
          'RELEASE_FINISH_IN_FLIGHT',
          `A finish for ${current.commit ?? 'no named commit'} is already running on this batch (request ${current.requestId}), and this call names ${commit ?? 'no commit'}. Read its outcome with GET /api/projects/${run.projectId}/release-batches/${runId}/state (\`finish\`); a new finish is taken once that one has failed.`,
        );
      }
      return { runId, finish: current, started: false };
    }
    if (current?.state === 'finished') {
      if (run.status === 'running' || run.status === 'paused') await enqueue(runId);
      return { runId, finish: current, started: false };
    }

    // A run that went `completed` with nothing left claimed has nothing to record; every other
    // run is held to what the work itself would refuse, here, before anything is written.
    const [left] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(issues)
      .where(eq(issues.releaseBatchRunId, runId));
    let sites: SiteRecord[] | null = current?.sites ?? null;
    if (!(run.status === 'completed' && (left?.n ?? 0) === 0)) {
      // Closing the roster is the batch's last production act: the approval that let it deploy lets it close.
      await assertApprovalAllowsAttempt(runId, run.projectId);
      await assertFinishable(runId, run);
      // every production site is named shipped, or the release holds as not shipped (ISS-1077)
      sites = admitSiteRecord(await resolveReleaseSites(run.projectId), options.sites, {
        metadata: run.metadata,
        fallback: commit ?? run.releaseVersion ?? '',
        remedy: `Deploy each one on this run and watch it go live, then finish naming every site; or abort with POST /api/projects/${run.projectId}/release-batches/${runId}/abort, which returns the roster to the gate.`,
      });
    }

    const now = new Date().toISOString();
    const record: ReleaseFinishRecord = {
      requestId: randomUUID(),
      state: 'accepted',
      commit,
      requestedBy: actor,
      acceptedAt: now,
      updatedAt: now,
      version: (current?.version ?? 0) + 1,
      owner: null,
      leaseUntil: null,
      workerStarts: 0,
      // What an earlier attempt already closed stays this batch's outcome: its claims are gone.
      closed: current?.closed ?? null,
      failed: current?.failed ?? null,
      refusal: null,
      verification: null,
      finishedAt: null,
      sites,
    };
    // Conditioned on the run too: an abort landing after the read above refuses on the next round.
    if (await compareAndSet(runId, current?.version ?? null, record, { runOpen: true })) {
      // a run that never reported the commit it cut owes its tag on the one its finish names
      if (commit !== null) await oweReleaseTag(runId, commit, 'finish');
      await enqueue(runId);
      return { runId, finish: record, started: true };
    }
  }
  throw new Error(`release batch ${runId}: its finish record kept moving under three reads`);
}

// ── The worker ──────────────────────────────────────────────────────────────

/**
 * One worker's hold on one attempt. Every write goes through `commit`, one at a
 * time, and the first one that finds the record moved ends the hold for good.
 */
function holdAttempt(runId: string, start: ReleaseFinishRecord) {
  let current = start;
  let lost = false;
  let chain: Promise<unknown> = Promise.resolve();

  type Patch = (
    r: ReleaseFinishRecord,
  ) => Partial<ReleaseFinishRecord> | Promise<Partial<ReleaseFinishRecord>>;

  /** With `ifCancelled`, `patch` lands only on a run not aborted and `ifCancelled` on an aborted one. */
  function commit(patch: Patch, ifCancelled?: Patch) {
    const step = chain.then(async () => {
      if (lost) throw fenceLost();
      let next = stamp(current, await patch(current));
      let landed = await compareAndSet(runId, current.version, next, { runOpen: !!ifCancelled });
      if (!landed && ifCancelled) {
        next = stamp(current, await ifCancelled(current));
        landed = await compareAndSet(runId, current.version, next);
      }
      if (!landed) {
        lost = true;
        throw fenceLost();
      }
      current = next;
      return next;
    });
    chain = step.catch(() => {});
    return step;
  }

  /**
   * Inside a closing write's own transaction: hold the run row and refuse unless this worker still
   * owns the attempt. A takeover rewrites the owner, and its compare-and-set waits on this lock.
   */
  async function fence(tx: Tx): Promise<void> {
    if (lost) throw fenceLost();
    const rows = await tx.execute<{ owner: string | null; status: string; metadata: unknown }>(sql`
      SELECT ${pipelineRuns.metadata} -> 'finish' ->> 'owner' AS owner, ${pipelineRuns.status} AS status,
        ${pipelineRuns.metadata} AS metadata
      FROM ${pipelineRuns} WHERE ${pipelineRuns.id} = ${runId}
      FOR UPDATE
    `);
    const row = rows[0];
    if (row?.owner !== current.owner) {
      lost = true;
      throw fenceLost();
    }
    if (row && batchAborted(row)) throw await abortedError(runId, tx);
  }

  return {
    commit,
    fence,
    get state() {
      return current.state;
    },
    renew: () =>
      IN_FLIGHT.has(current.state)
        ? commit(() => ({ leaseUntil: new Date(Date.now() + FINISH_LEASE_MS).toISOString() }))
        : Promise.resolve(current),
    get lost() {
      return lost;
    },
  };
}

function leaseStands(record: ReleaseFinishRecord, now: number): boolean {
  return record.owner !== null && record.leaseUntil !== null && Date.parse(record.leaseUntil) > now;
}

function refusalOf(err: unknown): FinishRefusal {
  const code = refusalCodeOf(err);
  if (code) return { code, reason: reasonOf(err), live: null };
  return {
    code: 'RELEASE_FINISH_ERRORED',
    reason: `the finish stopped on an error this code did not expect: ${err instanceof Error ? err.message : String(err)}. Nothing about the release is implied by it; call finish again to take a new attempt.`,
    live: null,
  };
}

/** A finish that stopped: its refusal written on the record, unless the hold was lost or it finished. */
async function recordFinishFailure(
  err: unknown,
  runId: string,
  hold: ReturnType<typeof holdAttempt>,
): Promise<void> {
  if (isRefusal(err, FENCE_LOST) || hold.lost) return;
  if (hold.state === 'finished') {
    // The roster is closed and recorded; only the run's close failed, which the sweep retries.
    logger.error({ err, runId }, 'release-batch: a finished release could not close its run');
    return;
  }
  const own = refusalOf(err);
  if (own.code === 'RELEASE_FINISH_ERRORED') {
    logger.error({ err, runId }, 'release-batch: a finish stopped on an unexpected error');
  }
  const failed = (refusal: FinishRefusal) => () => ({
    state: 'failed' as const,
    refusal,
    owner: null,
    leaseUntil: null,
    finishedAt: new Date().toISOString(),
  });
  // The write reads the run itself, so an abort landing just before it still wins, and the
  // abort's account is read only once that write has missed.
  await hold
    .commit(failed(own), async () => failed(refusalOf(await abortedError(runId)))())
    .catch(() => {});
  // An abort still between its stamp and its settle was read as `returning`; see rewordStoredAbort.
  await rewordStoredAbort(runId).catch((reworded) => {
    logger.error(
      { err: reworded, runId },
      'release-batch: an aborted refusal could not be re-read',
    );
  });
}

/**
 * The roster outcome so far: what an earlier pass of this attempt checkpointed, and what this
 * pass adds. A pass resumed after the claims were released finds none, and adds nothing.
 */
function mergeOutcome(
  prev: ReleaseFinishRecord,
  pass: { closed: string[]; failed: Array<{ id: string; reason: string }> },
): Pick<ReleaseFinishRecord, 'closed' | 'failed'> {
  const closed = [...new Set([...(prev.closed ?? []), ...pass.closed])];
  const failed = [...(prev.failed ?? []), ...pass.failed].filter(
    (f, i, all) => !closed.includes(f.id) && all.findIndex((g) => g.id === f.id) === i,
  );
  return { closed, failed };
}

/** The outcome, naming each issue it closed with a criterion no judge passed, as a record's answer does. */
async function withNotJudged(
  outcome: Pick<ReleaseFinishRecord, 'closed' | 'failed'>,
): Promise<Pick<ReleaseFinishRecord, 'closed' | 'failed' | 'notJudged'>> {
  const notJudged = await notJudgedOf(outcome.closed ?? []);
  return notJudged.length > 0 ? { ...outcome, notJudged } : outcome;
}

/** Throws the abort's refusal if somebody aborted this attempt's batch while it worked. */
async function refuseIfAborted(runId: string): Promise<void> {
  const run = await readReleaseRun(runId);
  if (run && batchAborted(run)) throw await abortedError(runId);
}

/**
 * Do the work of the attempt the run carries, if no live worker holds it.
 * Always ends with the record terminal, unless its lease was taken over.
 */
async function runReleaseBatchFinish(runId: string): Promise<void> {
  const run = await readReleaseRun(runId);
  const record = run ? readFinishRecord(run.metadata) : null;
  if (!run || !record) return;

  if (record.state === 'finished') {
    // The worker that wrote `finished` died before the run went terminal.
    if (run.status === 'running' || run.status === 'paused') {
      await closeRunIfOneShot(runId, 'completed');
    }
    return;
  }
  if (!isInFlight(record) || leaseStands(record, Date.now())) return;

  const owner = randomUUID();
  const hold = holdAttempt(runId, record);
  try {
    await hold.commit((r) => ({
      owner,
      leaseUntil: new Date(Date.now() + FINISH_LEASE_MS).toISOString(),
      workerStarts: r.workerStarts + 1,
      state: r.state === 'accepted' ? 'verifying' : r.state,
    }));
  } catch {
    return;
  }

  const heartbeat = setInterval(() => {
    hold.renew().catch(() => {});
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  try {
    await finishReleaseBatch(runId, record.requestedBy, {
      onRecorded: async () => {
        await refuseIfAborted(runId);
        await hold.commit(() => ({ state: 'closing', verification: RECORDED_VERIFICATION }));
      },
      fence: hold.fence,
      onRosterClosed: async (result) => {
        const run = await readReleaseRun(runId);
        const aborted = run !== undefined && batchAborted(run);
        // On an aborted batch the issues this pass could not close are where the abort put them,
        // not failures of the release, so only what truly closed is kept.
        await hold.commit((r) => mergeOutcome(r, aborted ? { ...result, failed: [] } : result));
        if (aborted) throw await abortedError(runId);
      },
      onClosed: async (result) => {
        await hold.commit(async (r) => ({
          ...(await withNotJudged(mergeOutcome(r, result))),
          state: 'finished',
          owner: null,
          leaseUntil: null,
          finishedAt: new Date().toISOString(),
          ...(r.commit
            ? { shipped: { from: 'finish' as const, said: 'named by its finish' } }
            : {}),
        }));
      },
    });
    // a finish that named no commit records the one the deploy it dispatched reported (ISS-1079)
    if (hold.state === 'finished') await recordObservedShippedCommit(runId);
  } catch (err) {
    await recordFinishFailure(err, runId, hold);
  } finally {
    clearInterval(heartbeat);
  }
}

// ── The sweep ───────────────────────────────────────────────────────────────

interface SweepRow extends Record<string, unknown> {
  id: string;
  status: string;
  metadata: unknown;
}

/** Whether this record, on a run at this status, is owed a wake-up now. */
function owedWakeUp(record: ReleaseFinishRecord, runStatus: string, now: number): boolean {
  if (record.state === 'finished') return runStatus === 'running' || runStatus === 'paused';
  if (!isInFlight(record)) return false;
  if (record.owner === null) return Date.parse(record.updatedAt) + FINISH_UNTAKEN_MS < now;
  return !leaseStands(record, now);
}

/**
 * Wake every attempt nobody is working: one whose owner stopped renewing, one
 * never taken, and one written `finished` whose run is still open.
 */
export async function resumeStrandedFinishes(
  now: Date = new Date(),
  enqueue: Enqueue = enqueueReleaseBatchFinish,
): Promise<{ woken: string[] }> {
  const rows = (await db.execute<SweepRow>(sql`
    SELECT id, status, metadata
    FROM pipeline_runs
    WHERE kind = 'system'
      AND metadata ->> 'source' = 'release-batch'
      AND metadata -> 'finish' ->> 'state' IN ('accepted', 'verifying', 'closing', 'finished')
      AND (metadata -> 'finish' ->> 'state' <> 'finished' OR status IN ('running', 'paused'))
  `)) as unknown as SweepRow[];

  const woken: string[] = [];
  for (const row of rows) {
    const record = readFinishRecord(row.metadata);
    if (!record || !owedWakeUp(record, row.status, now.getTime())) continue;
    await enqueue(row.id);
    woken.push(row.id);
  }
  if (woken.length > 0) {
    logger.warn({ woken }, 'release-batch: woke finish attempts nobody was working');
  }
  return { woken };
}

// ── The queue ───────────────────────────────────────────────────────────────

/**
 * Wake the job for this run. A failure to wake is logged, not thrown: the
 * attempt is already on the record, and the sweep wakes an untaken one.
 */
async function enqueueReleaseBatchFinish(runId: string): Promise<void> {
  try {
    const { boss } = await import('../queue/boss.js');
    await boss.send(RELEASE_FINISH_QUEUE, { runId }, { singletonKey: runId, retryLimit: 0 });
  } catch (err) {
    logger.warn({ err, runId }, 'release-batch: could not wake the finish job; the sweep will');
  }
}

const running = new Set<string>();

/**
 * The job only starts the work and returns. The work is held by its lease, not
 * by the queue, so one long verification does not hold a queue slot that
 * another project's finish is waiting for.
 */
function startWork(runId: string): void {
  if (running.has(runId)) return;
  running.add(runId);
  runReleaseBatchFinish(runId)
    .catch((err) => logger.error({ err, runId }, 'release-batch: finish worker crashed'))
    .finally(() => running.delete(runId));
}

let registered = false;

export async function registerReleaseBatchFinish(): Promise<void> {
  if (registered) return;
  const { boss } = await import('../queue/boss.js');
  await boss.createQueue(RELEASE_FINISH_QUEUE, { policy: 'short' });
  await boss.work<{ runId?: unknown }>(RELEASE_FINISH_QUEUE, { batchSize: 1 }, async (jobs) => {
    for (const job of jobs) {
      const runId = job.data?.runId;
      if (typeof runId === 'string') startWork(runId);
    }
  });
  registered = true;
}
