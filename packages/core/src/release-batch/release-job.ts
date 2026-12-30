// Where a run's release job stands (FB-1550): `release_attempts` holds deploy and verify acts only.

import type { JobStatus } from '@forge/contracts/job-machine';
import type { ReleaseJobView } from '@forge/contracts/releases';
import { type Said, say } from '@forge/contracts/said';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { inIds } from '../db/raw-sql.js';
import { rowsPerId } from '../db/read-memo.js';
import { jobs } from '../db/schema.js';
import { releaseJobWaits } from './release-job-wait.js';

export type ReleaseJob = ReleaseJobView;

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
  const queued = [...out.values()].flatMap((j) => (j.state === 'queued' ? [j.jobId] : []));
  const waits = await releaseJobWaits(queued);
  for (const [runId, job] of out) {
    if (job.state !== 'queued') continue;
    const wait = waits.get(job.jobId);
    if (wait) out.set(runId, { ...job, wait });
  }
  return out;
}

export function releaseJobAct(job: ReleaseJob): Said {
  if (job.state === 'none') return say('standing.act.releaseJobNone');
  if (job.state === 'queued' && job.wait && job.wait.max !== null) {
    const { box, inUse, max, position, queued } = job.wait;
    return say('standing.act.releaseJobQueuedOnBox', {
      since: job.since,
      box,
      inUse,
      max,
      position,
      queued,
    });
  }
  if (job.state === 'queued') return say('standing.act.releaseJobQueued', { since: job.since });
  if (job.state === 'held') return say('standing.act.releaseJobHeld', { since: job.since });
  if (job.state === 'ended') {
    return say('standing.act.releaseJobEnded', { status: job.status, since: job.since });
  }
  return job.sessionId
    ? say('standing.act.releaseJobWorking', { since: job.since })
    : say('standing.act.releaseJobDispatched', { since: job.since });
}
