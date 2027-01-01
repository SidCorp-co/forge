// A finish on a run a release job holds is refused while that job has deployed and tagged nothing,
// whether or not the finish names it; a run no job ever held stays the agent's own record (ISS-2403).

import { LIVE_JOB_STATUSES } from '@forge/contracts/job-machine';
import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { jobs, pipelineRuns } from '../db/schema.js';
import { releaseAttempts } from '../db/schema-release-ledger.js';
import { deployHoldsOf } from '../pipeline/index.js';
import { readFinishRecord } from './finish-record.js';
import { refuseRelease } from './refuse.js';
import { releaseTagOf } from './release-tag-record.js';

const isLive = (status: string) => (LIVE_JOB_STATUSES as readonly string[]).includes(status);

/** Forge holds a deploy act, an open deploy, or the release's tag for the run. */
async function deployedOrTagged(runId: string, metadata: unknown): Promise<boolean> {
  if (releaseTagOf(metadata)?.state === 'tagged') return true;
  if (Object.keys(deployHoldsOf(metadata)).length > 0) return true;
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
  return !!deployed;
}

export async function assertJobDeployed(runId: string, header: string | undefined): Promise<void> {
  const held = await db
    .select({ id: jobs.id, status: jobs.status })
    .from(jobs)
    .where(and(eq(jobs.pipelineRunId, runId), eq(jobs.type, 'release_batch')))
    .orderBy(desc(jobs.queuedAt));
  if (held.length === 0) return;
  const named = header?.trim() ? held.find((j) => j.id === header.trim()) : undefined;
  const job =
    named ?? held.find((j) => isLive(j.status)) ?? held.find((j) => j.status === 'done') ?? held[0];
  if (!job || job.status === 'done') return;
  const [run] = await db
    .select({ projectId: pipelineRuns.projectId, metadata: pipelineRuns.metadata })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1);
  if (!run || readFinishRecord(run.metadata)) return;
  if (await deployedOrTagged(runId, run.metadata)) return;
  const state = isLive(job.status) ? `is ${job.status}` : `ended ${job.status}`;
  const by = named ? 'this finish names that job' : 'this finish names no job';
  const abort = `POST /api/projects/${run.projectId}/release-batches/${runId}/abort`;
  const next = isLive(job.status)
    ? `Let the job deploy, or report its range (POST /api/projects/${run.projectId}/release-batches/${runId}/range, which tags its head), before it calls finish (GET /api/projects/${run.projectId}/release-batches/${runId}/state says where it stands), or, where no release is to happen, abort with ${abort}.`
    : `The release stays unshipped: abort with ${abort}, which returns the roster to the gate; where it did go out by the project's own route, record it afterwards with POST /api/projects/${run.projectId}/release-records.`;
  throw refuseRelease(
    'RELEASE_NOT_DEPLOYED',
    `Release job ${job.id} of this run ${state} and has not deployed or tagged: Forge holds no deploy act and no tag for the run, and ${by}. Nothing was recorded. ${next}`,
  );
}
