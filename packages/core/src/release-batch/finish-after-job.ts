// A finish from outside a live release job that has deployed and tagged nothing is refused (ISS-2403).

import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { jobs, pipelineRuns } from '../db/schema.js';
import { releaseAttempts } from '../db/schema-release-ledger.js';
import { deployHoldsOf } from '../pipeline/index.js';
import { readFinishRecord } from './finish-record.js';
import { refuseRelease } from './refuse.js';
import { releaseTagOf } from './release-tag-record.js';

const LIVE = ['queued', 'held', 'dispatched'] as const;

/** A call naming a job holds the run (`attempt-holds.ts`), and its finish is its word. */
export async function assertJobDeployed(runId: string, header: string | undefined): Promise<void> {
  if (header?.trim()) return;
  const [job] = await db
    .select({ id: jobs.id, status: jobs.status })
    .from(jobs)
    .where(
      and(
        eq(jobs.pipelineRunId, runId),
        eq(jobs.type, 'release_batch'),
        inArray(jobs.status, [...LIVE]),
      ),
    )
    .limit(1);
  if (!job) return;
  const [run] = await db
    .select({ projectId: pipelineRuns.projectId, metadata: pipelineRuns.metadata })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1);
  if (!run || readFinishRecord(run.metadata) || releaseTagOf(run.metadata)?.state === 'tagged') {
    return;
  }
  if (Object.keys(deployHoldsOf(run.metadata)).length > 0) return;
  const [deployed] = await db
    .select({ n: sql<number>`1` })
    .from(releaseAttempts)
    .where(
      and(
        eq(releaseAttempts.runId, runId),
        eq(releaseAttempts.stage, 'deploy'),
        ne(sql`coalesce(${releaseAttempts.verdict}, '')`, 'failed'),
      ),
    )
    .limit(1);
  if (deployed) return;
  throw refuseRelease(
    'RELEASE_NOT_DEPLOYED',
    `Release job ${job.id} of this run is ${job.status} and has not deployed or tagged: Forge holds no deploy act and no tag for the run, and this finish names no job. Nothing was recorded. Let the job finish its release and call finish itself (GET /api/projects/${run.projectId}/release-batches/${runId}/state says where it stands), or, where no release is to happen, abort with POST /api/projects/${run.projectId}/release-batches/${runId}/abort.`,
  );
}
