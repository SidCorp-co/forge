// The shipped releases a landing is weighed against for its shipped-in record. An issue marked before
// one was cut that reached the gate only after it was on no roster that could name it, though that
// release may hold its landing (forge-dev ISS-2378): it is owed too.

import { inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { memoizedPerId } from '../db/read-memo.js';
import { pipelineRuns } from '../db/schema.js';
import { arrivedAfterOf, reopenedAtOf } from '../issues/index.js';
import { RELEASE_GATE_STATUS } from './gate.js';
import { shippedReleaseRuns } from './shipped-releases.js';
import { shippedVersions } from './shipped-versions.js';
import { issueIdsOf } from './versions.js';

export interface OwedRelease {
  runId: string;
  version: string;
  commit: string | null;
  cutAt: Date;
  issueIds: readonly string[];
}

export async function owedReleases(projectId: string): Promise<OwedRelease[]> {
  const [batch, shipped] = await Promise.all([
    shippedReleaseRuns(projectId),
    shippedVersions(projectId),
  ]);
  const cut = new Set(batch.map((r) => r.runId));
  const recorded = shipped.filter((v) => !cut.has(v.runId));
  if (recorded.length === 0) return batch;
  const rosterOf = await memoizedPerId(
    'owedReleaseRosters',
    recorded.map((r) => r.runId),
    async (ids) => {
      const rows = await db
        .select({ id: pipelineRuns.id, roster: pipelineRuns.releaseRoster })
        .from(pipelineRuns)
        .where(inArray(pipelineRuns.id, [...ids]));
      return new Map(
        rows.map((r) => [r.id, issueIdsOf((r.roster ?? {}) as Record<string, unknown>)]),
      );
    },
  );
  return [...batch, ...recorded.map((v) => ({ ...v, issueIds: rosterOf.get(v.runId) ?? [] }))].sort(
    (a, b) => a.cutAt.getTime() - b.cutAt.getTime(),
  );
}

export async function arrivedOnlyAfter<H extends { releases: readonly { cutAt: Date }[] }>(
  held: ReadonlyMap<string, H>,
): Promise<[string, H][]> {
  const out: [string, H][] = [];
  for (const [id, h] of held) {
    const cutAt = h.releases[0]?.cutAt;
    if (!cutAt) continue;
    const [arrived, reopened] = await Promise.all([
      arrivedAfterOf(db, [id], RELEASE_GATE_STATUS, cutAt),
      reopenedAtOf(db, [id]),
    ]);
    // a reopen since that cut is a new round, which that release holds none of
    if (arrived.has(id) && !((reopened.get(id) ?? cutAt) > cutAt)) out.push([id, h]);
  }
  return out;
}
