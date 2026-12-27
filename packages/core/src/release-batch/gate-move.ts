// A release moves what it claimed to `awaiting_release` (REQ-137 BC-2): every one of them, or none.

import { inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { type IssueStatus, issues } from '../db/schema.js';
import { accountActor, draftMissingReleaseNotes, transitionIssueStatus } from '../issues/index.js';
import { readGateProfile } from '../project-config/index.js';
import { RELEASE_GATE_STATUS } from './gate.js';

const UNMOVED: ReadonlySet<string> = new Set<IssueStatus>(['open', 'in_progress']);

export async function moveClaimedToGate<Row extends { id: string; status: string }>(
  rows: Row[],
  runId: string,
  userId: string,
): Promise<Row[]> {
  const unmoved = rows.filter((r) => UNMOVED.has(r.status));
  if (unmoved.length === 0) return rows;
  const actor = await accountActor(userId);
  const unmovedIds = unmoved.map((r) => r.id);
  const found = await db
    .select({ id: issues.id, projectId: issues.projectId, reopenCount: issues.reopenCount })
    .from(issues)
    .where(inArray(issues.id, unmovedIds));
  const [first] = found;
  if (first && (await readGateProfile(first.projectId)) !== 'strict') {
    await draftMissingReleaseNotes(first.projectId, unmovedIds);
  }
  const byId = new Map(found.map((f) => [f.id, f]));
  await db.transaction(async (tx) => {
    for (const row of unmoved) {
      const issue = byId.get(row.id);
      if (!issue) continue;
      await transitionIssueStatus(
        { ...issue, status: row.status as IssueStatus },
        RELEASE_GATE_STATUS,
        actor,
        {
          release: { runId },
          tx,
        },
      );
    }
  });
  const moved = new Set(unmoved.map((r) => r.id));
  return rows.map((r) => (moved.has(r.id) ? { ...r, status: RELEASE_GATE_STATUS } : r));
}

export async function moveOneToGate(
  row: { id: string; status: IssueStatus },
  runId: string,
  userId: string,
): Promise<IssueStatus> {
  const [moved] = await moveClaimedToGate(
    [{ id: row.id, status: row.status as IssueStatus }],
    runId,
    userId,
  );
  return (moved?.status ?? row.status) as IssueStatus;
}
