import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { URGENT_PRIORITIES } from '../devices/index.js';
import { reasonedDecisionsOn } from '../issues/index.js';

/**
 * The last pass a project's master finished, as far as a silence is read from it: when it began, how
 * it closed and how many runs it declared.
 */
export interface FinishedPass {
  startedAt: Date;
  closeReason: string | null;
  dispatched: number;
}

export async function lastFinishedPass(projectId: string): Promise<FinishedPass | null> {
  const rows = (await db.execute(sql`
    SELECT started_at, close_reason, cardinality(dispatched) AS dispatched FROM master_passes
     WHERE project_id = ${projectId} AND ended_at IS NOT NULL
     ORDER BY started_at DESC LIMIT 1
  `)) as unknown as Array<{
    started_at: string | Date;
    close_reason: string | null;
    dispatched: number | string;
  }>;
  const row = rows[0];
  return row
    ? {
        startedAt: new Date(row.started_at),
        closeReason: row.close_reason,
        dispatched: Number(row.dispatched),
      }
    : null;
}

/**
 * The critical or high issues a pass left in silence (ISS-1706): it ended its turn with them
 * admissible, dispatched nothing, and recorded no decision on them since it began. Pure; a pass that
 * dispatched a run, or closed any other way than the turn ending, is no evidence the issue was passed.
 */
export function silentlyPassedOver<A extends { issueId: string; priority: string | null }>(
  admissible: readonly A[],
  pass: FinishedPass | null,
  decisions: readonly { issueId: string; at: Date }[],
): A[] {
  if (!pass || pass.closeReason !== 'turn_ended' || pass.dispatched > 0) return [];
  const since = pass.startedAt.getTime();
  return admissible.filter(
    (a) =>
      URGENT_PRIORITIES.has(a.priority ?? '') &&
      !decisions.some((d) => d.issueId === a.issueId && d.at.getTime() >= since),
  );
}

/** The admissible issues the project's last finished pass left in silence, read from its record. */
export async function readPassedOver<A extends { issueId: string; priority: string | null }>(
  projectId: string,
  admissible: readonly A[],
): Promise<A[]> {
  const urgent = admissible.filter((a) => URGENT_PRIORITIES.has(a.priority ?? ''));
  if (urgent.length === 0) return [];
  const pass = await lastFinishedPass(projectId);
  const decisions = pass ? await reasonedDecisionsOn(urgent.map((a) => a.issueId)) : [];
  return silentlyPassedOver(admissible, pass, decisions);
}
