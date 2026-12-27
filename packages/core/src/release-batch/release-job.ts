// Where a release run's job stands (FB-1550, FB-1621): waiting for a slot, or worked by which job and
// session, since when. The release page, the release read and the run's state read all say it from
// here; `release_attempts` holds the deploy and verify acts only, so an empty one says nothing of it.

import type { JobStatus } from '@forge/contracts/job-machine';
import { type Said, say } from '@forge/contracts/said';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { inIds } from '../db/raw-sql.js';
import { rowsPerId } from '../db/read-memo.js';
import { jobs } from '../db/schema.js';

export type ReleaseJob =
  | { state: 'none' }
  | {
      state: 'queued' | 'working' | 'held' | 'ended';
      jobId: string;
      status: JobStatus;
      sessionId: string | null;
      /** Since when it has waited, been worked or held, or when it ended. */
      since: string;
    };

interface JobRow {
  runId: string;
  id: string;
  status: JobStatus;
  sessionId: string | null;
  queuedAt: Date;
  dispatchedAt: Date | null;
  heldAt: Date | null;
  finishedAt: Date | null;
}

function jobOf(row: JobRow): ReleaseJob {
  const read = (state: 'queued' | 'working' | 'held' | 'ended', since: Date | null) => ({
    state,
    jobId: row.id,
    status: row.status,
    sessionId: row.sessionId,
    since: (since ?? row.queuedAt).toISOString(),
  });
  if (row.status === 'queued') return read('queued', row.queuedAt);
  if (row.status === 'dispatched') return read('working', row.dispatchedAt);
  if (row.status === 'held') return read('held', row.heldAt);
  return read('ended', row.finishedAt);
}

/** Each run's latest release job, `none` where no release job was ever queued on it. */
export async function releaseJobsOf(runIds: readonly string[]): Promise<Map<string, ReleaseJob>> {
  const rows = await rowsPerId(
    'releaseJobs',
    runIds,
    (some) =>
      db
        .select({
          runId: jobs.pipelineRunId,
          id: jobs.id,
          status: jobs.status,
          sessionId: jobs.agentSessionId,
          queuedAt: jobs.queuedAt,
          dispatchedAt: jobs.dispatchedAt,
          heldAt: jobs.heldAt,
          finishedAt: jobs.finishedAt,
        })
        .from(jobs)
        .where(and(inIds(jobs.pipelineRunId, some), eq(jobs.type, 'release_batch')))
        .orderBy(asc(jobs.queuedAt), asc(jobs.id)),
    (r) => r.runId,
  );
  const out = new Map<string, ReleaseJob>(runIds.map((id) => [id, { state: 'none' }]));
  for (const row of rows) out.set(row.runId, jobOf(row));
  return out;
}

const short = (id: string) => id.slice(0, 8);

/** The act a running release waits on, as its job stands. */
export function releaseJobAct(job: ReleaseJob): Said {
  if (job.state === 'none') return say('standing.act.releaseJobNone');
  if (job.state === 'queued') return say('standing.act.releaseJobQueued', { since: job.since });
  if (job.state === 'held') return say('standing.act.releaseJobHeld', { since: job.since });
  if (job.state === 'ended') {
    return say('standing.act.releaseJobEnded', { status: job.status, since: job.since });
  }
  return job.sessionId
    ? say('standing.act.releaseJobWorking', {
        job: short(job.jobId),
        session: short(job.sessionId),
        since: job.since,
      })
    : say('standing.act.releaseJobDispatched', { job: short(job.jobId), since: job.since });
}
