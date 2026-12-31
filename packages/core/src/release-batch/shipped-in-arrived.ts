// The shipped releases a landing is weighed against, one reaching the gate only after a cut included (ISS-2093).

import { inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { memoizedPerId } from '../db/read-memo.js';
import { pipelineRuns } from '../db/schema.js';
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

export type IssueMove = [status: string, at: string];

export function arrivedOnlyAfter(moves: readonly IssueMove[], cutAt: Date): boolean {
  const after = moves.filter(([, at]) => new Date(at) > cutAt).map(([to]) => to);
  return (
    after.includes(RELEASE_GATE_STATUS) &&
    !after.includes('reopen') &&
    moves.filter(([, at]) => new Date(at) <= cutAt).at(-1)?.[0] !== RELEASE_GATE_STATUS
  );
}
