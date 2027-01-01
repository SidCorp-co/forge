// Asks for one roster that waited out the declared check together open one release (ISS-2279 c51).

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
