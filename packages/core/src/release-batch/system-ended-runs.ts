// ISS-2249 c2: a release run ended unshipped with no person's abort is told to its master once, in its next pass.

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { readRunFailure } from '../pipeline/index.js';
import { stoppedLandingDeploys } from './landing-deploy.js';

export interface ReleaseRunEndedOwed {
  runId: string;
  version: string;
  endedAt: string;
  code: string;
  detail: string;
  step: string | null;
}

interface Row {
  id: string;
  version: string;
  finished_at: string | Date;
  metadata: unknown;
}

export async function releaseRunsEndedSince(
  projectId: string,
  since: Date,
): Promise<ReleaseRunEndedOwed[]> {
  const rows = (await db.execute(sql`
    SELECT id, release_version AS version, finished_at, metadata FROM pipeline_runs
     WHERE project_id = ${projectId}::uuid
       AND release_version IS NOT NULL AND release_released_at IS NULL
       AND metadata ->> 'source' = 'release-batch'
       AND status IN ('failed', 'cancelled')
       AND metadata -> 'abort' IS NULL
       AND finished_at > ${since.toISOString()}::timestamptz
     ORDER BY finished_at
  `)) as unknown as Row[];
  return rows.map((r) => {
    const failure = readRunFailure(r.metadata);
    return {
      runId: r.id,
      version: r.version,
      endedAt: new Date(r.finished_at).toISOString(),
      code: failure?.code ?? 'release_cancelled_without_abort',
      detail: failure?.detail ?? 'it ended with no cause on record',
      step: failure?.step ?? null,
    };
  });
}

export const releaseEndsOwedPorts = {
  stoppedDeploysOwed: stoppedLandingDeploys,
  releaseRunsEndedOwed: releaseRunsEndedSince,
};
