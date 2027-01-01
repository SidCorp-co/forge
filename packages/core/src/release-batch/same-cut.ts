// Two asks for the same roster that both waited out the declared check open one release, and the
// later one answers with it: no second run, no second version (ISS-2279 c51, FB-1481).

import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { db } from '../db/client.js';
import { lockXact } from '../lib/advisory-lock.js';
import type { CreateReleaseBatchResult } from './create.js';
import { RELEASE_GATE_STATUS } from './gate.js';
import { RECORDED_VERIFICATION } from './recorded.js';
import { rosterKey } from './version-rule.js';

export interface LiveCut {
  id: string;
  release_version: string | null;
  metadata: Record<string, unknown> | null;
}

const idsIn = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];

/**
 * The live release-batch run already cut for exactly `issueIds`, read under the project's version
 * lock, so an ask that opens a run after it is never racing one that is opening it.
 */
export async function sameCutUnderLock(
  tx: Tx,
  projectId: string,
  issueIds: readonly string[],
): Promise<LiveCut | null> {
  await lockXact(tx, 'releaseVersion', projectId);
  const rows = (await tx.execute(sql`
    SELECT r.id, r.release_version, r.metadata
      FROM pipeline_runs r
     WHERE r.project_id = ${projectId} AND r.kind = 'system'
       AND r.status IN ('running', 'paused') AND r.release_released_at IS NULL
       AND r.metadata ->> 'source' = 'release-batch'
     ORDER BY r.started_at DESC`)) as unknown as LiveCut[];
  const key = rosterKey(issueIds);
  return rows.find((r) => rosterKey(idsIn(r.metadata?.issueIds)) === key) ?? null;
}

/** The answer an ask for a roster a live cut already holds gets: that cut, as its first ask got it. */
export async function sameCutAnswer(cut: LiveCut): Promise<CreateReleaseBatchResult> {
  const metadata = cut.metadata ?? {};
  const [job] = (await db.execute(sql`
    SELECT id FROM jobs WHERE pipeline_run_id = ${cut.id} AND type = 'release_batch'
     ORDER BY queued_at DESC LIMIT 1`)) as unknown as { id: string }[];
  const chose = (metadata.versionCut as { chose?: CreateReleaseBatchResult['versionChoice'] })
    ?.chose;
  return {
    runId: cut.id,
    jobId: job?.id ?? null,
    issueIds: idsIn(metadata.issueIds),
    gateStatus: RELEASE_GATE_STATUS,
    version: cut.release_version ?? '',
    versionChoice: chose ?? { step: 'reused', why: `release run ${cut.id} already wears it` },
    alreadyWorking: true,
    ownerDeadlineAt: null,
    verification: RECORDED_VERIFICATION,
  };
}
