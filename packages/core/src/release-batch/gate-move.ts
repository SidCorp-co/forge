// The release's own move of the landed issues it claimed to `awaiting_release` (REQ-137 BC-2): all
// of them or none, so a refused one leaves every status where it stood.

import { inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { type IssueStatus, issues } from '../db/schema.js';
import { accountActor, transitionIssueStatus } from '../issues/index.js';
import { RELEASE_GATE_STATUS } from './gate.js';

/** Statuses a claimed row has yet to leave; every other one it claimed stands where it waits. */
const UNMOVED: ReadonlySet<string> = new Set<IssueStatus>(['open', 'in_progress']);

export async function moveClaimedToGate<Row extends { id: string; status: string }>(
  rows: Row[],
  runId: string,
  userId: string,
): Promise<Row[]> {
  const unmoved = rows.filter((r) => UNMOVED.has(r.status));
  if (unmoved.length === 0) return rows;
  const actor = await accountActor(userId);
  const found = await db
    .select({ id: issues.id, projectId: issues.projectId, reopenCount: issues.reopenCount })
    .from(issues)
    .where(
      inArray(
        issues.id,
        unmoved.map((r) => r.id),
      ),
    );
  const byId = new Map(found.map((f) => [f.id, f]));
  await db.transaction(async (tx) => {
    for (const row of unmoved) {
      const issue = byId.get(row.id);
      if (!issue) continue;
      await transitionIssueStatus(
        { ...issue, status: row.status as IssueStatus },
        RELEASE_GATE_STATUS,
        actor,
        { release: { runId }, tx },
      );
    }
  });
  const moved = new Set(unmoved.map((r) => r.id));
  return rows.map((r) => (moved.has(r.id) ? { ...r, status: RELEASE_GATE_STATUS } : r));
}
