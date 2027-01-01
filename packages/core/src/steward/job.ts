// A steward act that needs the codebase or the running build (REQ-48 BC-4, BC-10) runs as one
// issue-less runner job of type `steward`, templated on the onboarding job: its prompt is the act's
// method, so the runner never branches on the type. The steward account's token is minted when a box
// claims the job and handed in the brief, never stored with the job; it is revoked when the job ends.
// Where no runner is bound the run ends failed naming it: it never falls back to a gateway guess.
// Whether it may start is its project's slot on the box (`dispatch.ts`), never a count of its own.

import type { PoolClaimRefusalCode } from '@forge/contracts/devices';
import { OCCUPYING_JOB_STATUSES } from '@forge/contracts/job-machine';
import { HOLD_PAYLOAD_KEY, type HoldState } from '@forge/contracts/jobs';
import { STEWARD_ACTS, type StewardAct, type StewardRefusalCode } from '@forge/contracts/steward';
import { ROLE_RUBRICS } from '@forge/contracts/support-reply-audit';
import { and, eq, like, or, sql } from 'drizzle-orm';
import { lockPatName, revokeLiveTokens } from '../credentials/pat.js';
import { turnAuthorityRefusalOf } from '../credentials/turn-credential.js';
import { db, type Tx, type TxOnly } from '../db/client.js';
import { jobs, personalAccessTokens, runners } from '../db/schema.js';
import { finalizeJobDone, PANE_LOST_REPEATEDLY } from '../jobs/index.js';
import { env } from '../lib/env.js';
import { RefusalError, refuser } from '../lib/refusal.js';
import { requireDeclaredOn } from '../permissions/index.js';
import { emitPipelineWedge, insertAndEnqueueJob, openOneShotRun } from '../pipeline/index.js';
import { stewardAccountOf } from './account.js';
import { mintStewardCredential } from './credential.js';
import { type StewardSelfAudit, stewardPorts } from './ports.js';
import { actContext, actPrompt } from './prompts.js';
import { endRun, type RunRow, runOfProject } from './runs-store.js';

/** The hold a job placed for a person's ask carries: it never releases itself. */
const heldState = (): HoldState => ({
  reason: PANE_LOST_REPEATEDLY,
  heldAt: new Date().toISOString(),
  autoRelease: false,
});

/** The job's own limit, and its token's life past it. */
const JOB_TIMEOUT_SECONDS = 3600;
const JOB_TOKEN_TTL_MS = (JOB_TIMEOUT_SECONDS + 10 * 60) * 1000;

export type JobStart = { ok: true; jobId: string } | { ok: false; failure: string };

/** The boxes the project is bound to, where its steward job may run and holds its slot. */
export async function boxesOf(projectId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ deviceId: runners.deviceId })
    .from(runners)
    .where(eq(runners.projectId, projectId));
  return rows.map((r) => r.deviceId);
}

/** The job's last act: the door that settles it, named with its body, so the job never ends unsettled. */
export const jobDoneStep = (run: RunRow) =>
  [
    `Your last act, whatever happened: \`POST /api/projects/${run.projectId}/steward-runs/${run.id}/done\` with \`{"refused": []}\`.`,
    'Audit your run in the same call where you can: `failed` names each line of the steward rubric or card red flag you tripped (`{ line | redFlag, why }`), `missed` each capability you should have reached for (`{ door, why }`); its card says how. The steward rubric, line by line:',
    ...Object.entries(ROLE_RUBRICS.steward).map(([line, owes]) => `- \`${line}\`: ${owes}`),
    'Any entry in `refused` or `broken` closes the run failed, and your token ends with this call, so list only a write that never landed: name in `refused` one a door refused (a 4xx) that no corrected resend landed, as `METHOD path: CODE detail`, and in `broken` one a door could not answer (a 5xx) that never landed. A write you corrected and resent, or a probe you expected to be refused, is not refused; leave both empty where every write landed.',
    'This is what ends the job. Without it the box reads a finished agent as a failed job a quarter hour later, and the run fails with it.',
  ].join('\n');

/**
 * The job's brief: each act's method, chosen by whether the project has a running build Forge
 * observes, and the release facts a gateway turn is given too, so a job never restates the project's
 * release otherwise (adminhub-fe ISS-36: a follow-through told nothing judged a runtime nothing runs).
 */
export async function stewardJobBrief(run: RunRow, acts: readonly StewardAct[]): Promise<string> {
  const [production, judgedOn, facts] = await Promise.all([
    stewardPorts().production(run.projectId),
    stewardPorts().judgedOn(run.projectId),
    run.subjectKind === 'issue' ? stewardPorts().releaseFacts(run.projectId, run.subjectId) : null,
  ]);
  const [methods, context] = await Promise.all([
    Promise.all(acts.map((a) => actPrompt(a, production, judgedOn))),
    actContext(run, 'read by the run', facts),
  ]);
  return [
    ...methods,
    context,
    `Project id: ${run.projectId}. Steward run: ${run.id}.`,
    jobDoneStep(run),
  ].join('\n\n');
}

/**
 * How the job is placed after its item's box lost the last jobs' panes (ISS-1415,
 * `pane-loss.ts`): at once, after the wait, or held for a person's resume, which is their ask.
 */
export type JobPlacing =
  | { kind: 'now' }
  | { kind: 'after'; at: Date; paneLosses: number }
  | { kind: 'held'; paneLosses: number; said: string };

/** Tell a person the item's job waits on their resume: the item, the failure and the count. */
async function tellHeld(run: RunRow, jobId: string, said: string): Promise<void> {
  await emitPipelineWedge({
    projectId: run.projectId,
    issueId: run.subjectKind === 'issue' ? run.subjectId : null,
    hop: 'dispatch',
    entity: 'job',
    entityId: jobId,
    reason: PANE_LOST_REPEATEDLY,
    action:
      'Resume the held job (POST /api/jobs/:id/resume) once its box keeps its panes, or cancel it.',
    title: `Steward work on ${run.subjectKey} held: its box keeps losing the job's pane`,
    summary: said,
    nextStep:
      'Once the box keeps its panes (update its runner), resume the held job: that is the ask that places it again.',
  });
}

/** Queue the run's runner acts as one steward job, or say why none can run. */
export async function enqueueStewardJob(
  run: RunRow,
  acts: readonly StewardAct[],
  placing: JobPlacing = { kind: 'now' },
  retry?: { of: string; alongside: (tx: TxOnly, jobId: string) => Promise<void> },
): Promise<JobStart> {
  if ((await boxesOf(run.projectId)).length === 0) {
    return {
      ok: false,
      failure: `no runner is bound to this project, so ${acts.join(' and ')} on ${run.subjectKey} cannot run; it needs the codebase and the running build, and is never guessed on the gateway instead`,
    };
  }
  const stewardId = await stewardAccountOf(run.projectId);
  const pipelineRun = await openOneShotRun({
    projectId: run.projectId,
    kind: 'system',
    metadata: { source: 'steward', stewardRunId: run.id, acts: [...acts] },
  });
  const { jobId } = await insertAndEnqueueJob({
    projectId: run.projectId,
    issueId: null,
    pipelineRunId: pipelineRun.id,
    createdBy: stewardId,
    type: 'steward',
    skillName: `steward-${acts.join('-')}`,
    promptString: await stewardJobBrief(run, acts),
    payloadExtras: {
      stewardRunId: run.id,
      stewardActs: [...acts],
      timeoutSeconds: JOB_TIMEOUT_SECONDS,
      ...(placing.kind === 'now' ? {} : { paneLosses: placing.paneLosses }),
      ...(placing.kind === 'held' ? { [HOLD_PAYLOAD_KEY]: heldState() } : {}),
    },
    ...(placing.kind === 'after' ? { retryAfterAt: placing.at } : {}),
    ...(placing.kind === 'held' ? { heldFor: PANE_LOST_REPEATEDLY } : {}),
    ...(retry ? { retry } : {}),
  });
  if (placing.kind === 'held') await tellHeld(run, jobId, placing.said);
  return { ok: true, jobId };
}

/** The name every token of one job sits under; each prepare's own is `<this> #<n>`. */
const jobTokenName = (jobId: string) => `steward job ${jobId}`;

/** The job's tokens, live or not: the one name earlier prepares took, and each `#<n>` beneath it. */
const ofJob = (stewardId: string, jobId: string) =>
  and(
    eq(personalAccessTokens.userId, stewardId),
    or(
      eq(personalAccessTokens.name, jobTokenName(jobId)),
      like(personalAccessTokens.name, `${jobTokenName(jobId)} #%`),
    ),
  );

/** A claimed steward job's prepare that cannot hand it a token, refused under the pool's own code. */
const refuseClaim = refuser<PoolClaimRefusalCode>('POOL_STEWARD_CANNOT_ACT');

/** The acts a steward job was enqueued for, which its token's approvals follow; a job naming none is refused. */
function jobActsOf(job: { id: string; payload: unknown }): StewardAct[] {
  const named = (job.payload as { stewardActs?: unknown } | null)?.stewardActs;
  const acts = Array.isArray(named) ? STEWARD_ACTS.filter((a) => named.includes(a)) : [];
  if (acts.length === 0 || !Array.isArray(named) || acts.length !== named.length) {
    throw refuseClaim(
      'POOL_STEWARD_CANNOT_ACT',
      `steward job ${job.id} names no steward acts its token can be minted for (payload.stewardActs is ${JSON.stringify(named)})`,
    );
  }
  return acts;
}

/** Revoke every live steward token of one job: its end's act, never a prepare's. */
const revokeLiveJobTokens = (tx: Tx, stewardId: string, jobId: string) =>
  revokeLiveTokens({ userId: stewardId, family: jobTokenName(jobId) }, tx);

/** The next prepare's token name, counting every token the job was ever handed. */
async function nextJobTokenName(tx: Tx, stewardId: string, jobId: string): Promise<string> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(personalAccessTokens)
    .where(ofJob(stewardId, jobId));
  return `${jobTokenName(jobId)} #${(row?.n ?? 0) + 1}`;
}

/**
 * The credential section a claimed steward job's brief ends with: the steward account's token for
 * this job, minted now under a name of its own beneath the job's, so the job's end revokes it. It is
 * minted only while this prepare's hold stands (`hold`), and the job's earlier tokens are revoked
 * first: the job is still queued, so it never started and no pane works on them, and a job prepared
 * again (its answer lost, its hold given back) holds one live token, never one per prepare
 * (ISS-1651). A prepare whose hold was taken again meanwhile is refused POOL_HOLD_LOST and mints
 * nothing. A steward that cannot act is refused POOL_STEWARD_CANNOT_ACT, naming why.
 */
export async function stewardJobCredential(
  job: { id: string; projectId: string; payload: unknown },
  hold: { sessionId: string; heldAt: Date },
): Promise<string> {
  const acts = jobActsOf(job);
  const stewardId = await stewardAccountOf(job.projectId);
  const credential = await db
    .transaction(async (tx) => {
      await lockPatName(tx, jobTokenName(job.id));
      await assertHoldStands(tx, job.id, hold);
      await revokeLiveJobTokens(tx, stewardId, job.id);
      return mintStewardCredential({
        projectId: job.projectId,
        stewardId,
        acts,
        ttlMs: JOB_TOKEN_TTL_MS,
        name: await nextJobTokenName(tx, stewardId, job.id),
        tx,
      });
    })
    .catch((err: unknown) => {
      const refused = turnAuthorityRefusalOf(err);
      if (!refused) throw err;
      throw refuseClaim(
        'POOL_STEWARD_CANNOT_ACT',
        `steward job ${job.id} cannot be handed a token: ${refused.code}: ${refused.message}`,
      );
    });
  const base = env.PUBLIC_API_BASE_URL ?? env.APP_BASE_URL;
  return stewardCredentialBrief(base, credential.token);
}

export const stewardCredentialBrief = (base: string, token: string): string =>
  [
    "You act as this project's steward account, not as this box. Make every Forge call this act names over HTTP:",
    `  curl -sS -H "Authorization: Bearer ${token}" -H 'content-type: application/json' ${base}/api/...`,
    "The token reaches this project alone, holds only the steward's grants, and is revoked when this job ends. Never write it anywhere.",
    'One script making several calls takes it from a variable given on the command that runs it, so the file never holds it: `STEWARD_TOKEN=<the token above> sh calls.sh`, and in calls.sh each call sends `-H "Authorization: Bearer $STEWARD_TOKEN"`.',
  ].join('\n');

/** The queued job still held under this prepare's stamp, its row locked to the mint; else refused. */
async function assertHoldStands(
  tx: Tx,
  jobId: string,
  hold: { sessionId: string; heldAt: Date },
): Promise<void> {
  const [held] = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.id, jobId),
        eq(jobs.status, 'queued'),
        eq(jobs.heldBy, hold.sessionId),
        eq(jobs.heldAt, hold.heldAt),
      ),
    )
    .for('update');
  if (held) return;
  throw refuseClaim(
    'POOL_HOLD_LOST',
    `steward job ${jobId} is no longer held by this prepare (session ${hold.sessionId}), so no token was minted for it`,
  );
}

/** Revoke every live token a steward job that never started was handed; any other job has none. */
export async function revokeUnstartedJobTokens(
  tx: Tx,
  job: { id: string; projectId: string; type: string },
): Promise<void> {
  if (job.type !== 'steward') return;
  await revokeLiveJobTokens(tx, await stewardAccountOf(job.projectId), job.id);
}

/** Revoke the job's steward tokens that are still live. */
export async function revokeJobCredential(projectId: string, jobId: string): Promise<void> {
  await revokeLiveJobTokens(db, await stewardAccountOf(projectId), jobId);
}

/**
 * A steward job that ended holds no live token, whatever ended it: the job's own transition
 * delivers this, and a failed delivery is retried, so a revoke a done call lost still lands.
 */
export async function revokeEndedJobCredential(projectId: string, jobId: string): Promise<void> {
  const [job] = await db.select({ type: jobs.type }).from(jobs).where(eq(jobs.id, jobId)).limit(1);
  if (job?.type === 'steward') await revokeJobCredential(projectId, jobId);
}

/** Job failure kinds that are Forge's or the box's, never the work of the job's agent. */
const NOT_THE_AGENTS = ['infra', 'timeout', 'transient-cc'];

/**
 * Why a steward run's job ended before its acts were done, as the run records it. A job Forge or
 * its box ended (cancelled, or failed for infra, a timeout or a transient fault) took its token with
 * it while its agent may still have been working, so the run names that end and why, never the
 * agent's failure (ISS-1004, FB-511: the agent's reads and its done call answered INVALID_TOKEN).
 */
export async function jobEndFailure(jobId: string, status: string | null): Promise<string> {
  const [job] = await db
    .select({ kind: jobs.failureKind, reason: jobs.failureReason, error: jobs.error })
    .from(jobs)
    .where(eq(jobs.id, jobId))
    .limit(1);
  const why = job?.reason ?? job?.error ?? null;
  const said = why ? ` (${job?.kind ? `${job.kind}: ` : ''}${why})` : '';
  if (status === 'cancelled' || (job?.kind && NOT_THE_AGENTS.includes(job.kind))) {
    return `Forge ended the steward job ${jobId} ${status ?? 'unread'}${said} before its acts were done, and revoked its token with it: not a failure of its agent`;
  }
  return `the steward job ${jobId} ended ${status ?? 'unread'}${said} before its acts were done`;
}

const refuse = refuser<StewardRefusalCode>('STEWARD_RUN_UNKNOWN');

/**
 * A steward job's last act (REQ-48 BC-1): the steward account says its acts are over, and which
 * writes a door refused or could not answer. The run ends `done`, or `failed` naming each (a refused
 * act waits for the standing to move, a broken one is tried again), the job is settled done so the
 * box never reads the quiet pane as a failed job, and its token is revoked last. A call that finds
 * the run ended and its job still live settles the job, so a settlement cut short is finished by
 * the retry. Only the project's steward settles its own run.
 */
export async function finishStewardJob(input: {
  projectId: string;
  runId: string;
  userId: string;
  refused: readonly string[];
  broken?: readonly string[];
  /**
   * The job's audit of its own run (ISS-1251), where it made one: kept before the run ends, so a door
   * it names that cannot stand is refused with the run still open to a corrected call.
   */
  audit?: Pick<StewardSelfAudit, 'failed' | 'missed'>;
}): Promise<'done' | 'failed'> {
  await requireDeclaredOn(input.projectId, input.userId, 'project.read');
  const stewardId = await stewardAccountOf(input.projectId);
  if (input.userId !== stewardId) {
    throw refuse(
      'STEWARD_RUN_FORBIDDEN',
      "a steward run's job is settled by the project's steward account alone.",
    );
  }
  const run = await runOfProject(input.projectId, input.runId);
  const [job] = run?.jobId
    ? await db.select().from(jobs).where(eq(jobs.id, run.jobId)).limit(1)
    : [];
  if (!run)
    throw refuse('STEWARD_RUN_UNKNOWN', `no steward run ${input.runId} in this project`, '/runId');
  const jobLive =
    job !== undefined && (OCCUPYING_JOB_STATUSES as readonly string[]).includes(job.status);
  const ended = run.state === 'done' || run.state === 'failed';
  if (!job || !(run.state === 'running' || (ended && jobLive))) {
    throw refuse(
      'STEWARD_RUN_NOT_JOB',
      `steward run ${run.id} is ${run.state}${job ? '' : ' with no job'}; only a running run's own job settles it.`,
      '/runId',
    );
  }
  if (input.audit) {
    const kept = await stewardPorts().keepSelfAudit({
      projectId: input.projectId,
      runId: run.id,
      userId: input.userId,
      subject: { kind: run.subjectKind, id: run.subjectId, key: run.subjectKey },
      ...input.audit,
    });
    if (!kept.ok) throw new RefusalError(kept.refusals, 'SELF_AUDIT_REFUSED');
  }
  let state: 'done' | 'failed' = run.state === 'failed' ? 'failed' : 'done';
  if (run.state === 'running') {
    const acts = run.actsToRun.join(', ');
    const failures = [
      ...input.refused.map((r) => `${acts}: the door refused ${r}`),
      ...(input.broken ?? []).map((r) => `${acts}: the door broke ${r}`),
    ];
    state = failures.length > 0 ? 'failed' : 'done';
    await endRun(
      run.id,
      state === 'failed'
        ? {
            state,
            failure: failures.join('\n'),
            kind: (input.broken ?? []).length > 0 ? 'error' : 'refused',
          }
        : { state },
    );
  }
  if (jobLive) await finalizeJobDone(job, 'steward_run_settled');
  await revokeJobCredential(input.projectId, job.id);
  return state;
}
