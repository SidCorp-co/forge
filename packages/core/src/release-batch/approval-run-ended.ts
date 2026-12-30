// ISS-2249 c3 (sid-sso, run 374ed7f5, job 58990bb3): an approval decided on a release run that already
// ended was accepted (200) and changed nothing. A decision is refused on an ended run, naming how it
// ended and its last release job; an open run parked on its approval is carried on (ISS-1253).

import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { jobs, pipelineRuns } from '../db/schema.js';
import { readRunFailure } from '../pipeline/index.js';
import { refuseRelease } from './refuse.js';

/** Refuses a decision on release run `runId` once it has ended; an open run passes. */
export async function refuseDecisionOnEndedRun(runId: string): Promise<void> {
  const [run] = await db
    .select({
      status: pipelineRuns.status,
      releasedAt: pipelineRuns.releaseReleasedAt,
      metadata: pipelineRuns.metadata,
    })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1);
  if (!run || (run.status === 'running' && run.releasedAt === null)) return;
  const [job] = await db
    .select({ id: jobs.id, status: jobs.status })
    .from(jobs)
    .where(and(eq(jobs.pipelineRunId, runId), eq(jobs.type, 'release_batch')))
    .orderBy(desc(jobs.queuedAt))
    .limit(1);
  const ended = run.releasedAt ? 'shipped' : run.status;
  const failure = readRunFailure(run.metadata);
  const why = failure ? ` (${failure.code}: ${failure.detail})` : '';
  const last = job
    ? `; its last release job ${job.id} is ${job.status}`
    : '; it ran no release job';
  throw refuseRelease(
    'RELEASE_RUN_CONCLUDED',
    `release run ${runId} already ended ${ended}${why}${last}: a decision on it changes nothing`,
  );
}
