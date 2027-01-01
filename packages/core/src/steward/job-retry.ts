// An asked retry of a stopped steward job (ISS-2420): a new run over the same item, acts and basis, since
// `job.ts:finishStewardJob` settles only a running run's own job; the ask overrides the repeat guard.

import { STEWARD_ACTS, type StewardAct } from '@forge/contracts/steward';
import { and, eq, inArray } from 'drizzle-orm';
import { db, type TxOnly } from '../db/client.js';
import { stewardRuns } from '../db/schema-steward-runs.js';
import { isUniqueViolation } from '../lib/db-errors.js';
import { settleJobRun } from './dispatch.js';
import { boxesOf, enqueueStewardJob } from './job.js';
import { stewardStanceOf } from './policy.js';
import {
  endRun,
  LIVE_RUN_STATES,
  markStarted,
  type RunRow,
  runOfProject,
  stampRun,
} from './runs-store.js';

type Refused = {
  ok: false;
  code: 'JOB_RETRY_SUBJECT_BUSY' | 'JOB_RETRY_NOT_RETRIED_HERE';
  detail: string;
};
type Retried = { ok: true; jobId: string } | Refused;

const no = (code: Refused['code'], detail: string): Refused => ({ ok: false, code, detail });

function actsOf(payload: unknown): StewardAct[] {
  const named = (payload as { stewardActs?: unknown } | null)?.stewardActs;
  return Array.isArray(named) ? STEWARD_ACTS.filter((a) => named.includes(a)) : [];
}

async function liveRunOf(run: RunRow): Promise<RunRow | null> {
  const [live] = await db
    .select()
    .from(stewardRuns)
    .where(
      and(
        eq(stewardRuns.subjectKind, run.subjectKind),
        eq(stewardRuns.subjectId, run.subjectId),
        inArray(stewardRuns.state, [...LIVE_RUN_STATES]),
      ),
    )
    .limit(1);
  return live ?? null;
}

const busy = (stopped: RunRow, live: RunRow): Refused =>
  no(
    'JOB_RETRY_SUBJECT_BUSY',
    `${stopped.subjectKey} already holds a live steward run, ${live.id} (${live.state}${live.jobId ? `, job ${live.jobId}` : ''}), and an item holds one live run at a time: read that run before asking another. No job was queued.`,
  );

async function openRetryRun(stopped: RunRow, acts: StewardAct[]): Promise<RunRow | Refused> {
  const live = await liveRunOf(stopped);
  if (live) return busy(stopped, live);
  try {
    const [run] = await db
      .insert(stewardRuns)
      .values({
        projectId: stopped.projectId,
        subjectKind: stopped.subjectKind,
        subjectId: stopped.subjectId,
        subjectKey: stopped.subjectKey,
        trigger: stopped.trigger,
        events: stopped.events,
        actsToRun: acts,
        basis: stopped.basis,
        state: 'running',
        notBefore: new Date(),
      })
      .returning();
    if (!run) throw new Error('steward: the retry run insert returned no row');
    return run;
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const raced = await liveRunOf(stopped);
    if (!raced) throw err;
    return busy(stopped, raced);
  }
}

export async function retryStewardJob(
  job: { id: string; projectId: string; payload: unknown; status: string },
  alongside: (tx: TxOnly, jobId: string) => Promise<void>,
): Promise<Retried> {
  const runId = (job.payload as { stewardRunId?: unknown } | null)?.stewardRunId;
  const stopped = typeof runId === 'string' ? await runOfProject(job.projectId, runId) : null;
  const acts = actsOf(job.payload);
  if (!stopped || acts.length === 0) {
    return no(
      'JOB_RETRY_NOT_RETRIED_HERE',
      `steward job ${job.id} names no steward run of its project with acts to run again, so nothing was written (payload.stewardRunId ${JSON.stringify(runId ?? null)}, payload.stewardActs ${JSON.stringify((job.payload as { stewardActs?: unknown } | null)?.stewardActs ?? null)}).`,
    );
  }
  if (!(await stewardStanceOf(job.projectId)).enabled) {
    return no(
      'JOB_RETRY_NOT_RETRIED_HERE',
      `the project's steward is off, so no steward job of it runs: turn the steward on before retrying job ${job.id}. Nothing was written.`,
    );
  }
  if ((await boxesOf(job.projectId)).length === 0) {
    return no(
      'JOB_RETRY_NOT_RETRIED_HERE',
      `no runner is bound to this project, so steward job ${job.id} has no box to run again on: bind one first. Nothing was written.`,
    );
  }
  if (stopped.state === 'running' && stopped.jobId === job.id) {
    await settleJobRun(stopped, job.status);
  }
  const run = await openRetryRun(stopped, acts);
  if ('ok' in run) return run;
  await markStarted(run.id);
  let started: Awaited<ReturnType<typeof enqueueStewardJob>>;
  try {
    started = await enqueueStewardJob(run, acts, { kind: 'now' }, { of: job.id, alongside });
  } catch (err) {
    await endRun(run.id, {
      state: 'failed',
      failure: `the retry of job ${job.id} queued no job: ${err instanceof Error ? err.message : String(err)}`,
      kind: 'error',
    });
    throw err;
  }
  if (!started.ok) {
    await endRun(run.id, { state: 'failed', failure: started.failure, kind: 'error' });
    return no('JOB_RETRY_NOT_RETRIED_HERE', `${started.failure}.`);
  }
  await stampRun(run.id, { jobId: started.jobId });
  return { ok: true, jobId: started.jobId };
}
