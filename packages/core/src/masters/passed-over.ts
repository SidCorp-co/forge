import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { idList } from '../db/raw-sql.js';
import { URGENT_PRIORITIES } from '../devices/index.js';
import { reasonedDecisionsOn } from '../issues/index.js';
import { canonicalIssueKeySql, runGroupHolds } from '../lib/issue-run-group.js';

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

export interface SinceReady {
  issueId: string;
  readyAt: Date;
  declared: boolean;
}

/** Urgent issues no run or standing decision has answered since they last became ready (ISS-1706). */
export function silentlyPassedOver<A extends { issueId: string; priority: string | null }>(
  admissible: readonly A[],
  pass: FinishedPass | null,
  decisions: readonly { issueId: string; at: Date; until?: Date | null }[],
  ready: readonly SinceReady[] = [],
  now: Date = new Date(),
): A[] {
  if (pass?.closeReason !== 'turn_ended' || pass.dispatched > 0) return [];
  return admissible.filter((a) => {
    if (!URGENT_PRIORITIES.has(a.priority ?? '')) return false;
    const read = ready.find((r) => r.issueId === a.issueId);
    if (read?.declared) return false;
    const since = (read?.readyAt ?? pass.startedAt).getTime();
    return !decisions.some(
      (d) =>
        d.issueId === a.issueId &&
        d.at.getTime() >= since &&
        !(d.until && d.until.getTime() <= now.getTime()),
    );
  });
}

async function readSinceReady(issueIds: readonly string[]): Promise<SinceReady[]> {
  const rows = (await db.execute(sql`
    WITH ready AS (
      SELECT i.id, i.project_id, i.iss_seq,
             coalesce(
               (SELECT max(k.created_at) FROM kernel_transitions k
                 WHERE k.entity = 'issue' AND k.entity_id = i.id AND k.to_status = i.status),
               i.created_at) AS ready_at
        FROM issues i WHERE i.id IN (${idList([...issueIds])})
    )
    SELECT ready.id, ready.ready_at,
           EXISTS (
             SELECT 1 FROM pipeline_runs r
              WHERE r.project_id = ready.project_id AND r.created_at >= ready.ready_at
                AND (r.issue_id = ready.id
                  OR ${runGroupHolds(sql`r.metadata`, canonicalIssueKeySql(sql`ready.iss_seq`))})
           ) AS declared
      FROM ready
  `)) as unknown as Array<{ id: string; ready_at: string | Date; declared: boolean }>;
  return rows.map((r) => ({ issueId: r.id, readyAt: new Date(r.ready_at), declared: r.declared }));
}

/** The admissible issues the project's last finished pass left in silence, read from its record. */
export async function readPassedOver<A extends { issueId: string; priority: string | null }>(
  projectId: string,
  admissible: readonly A[],
): Promise<A[]> {
  const urgent = admissible.filter((a) => URGENT_PRIORITIES.has(a.priority ?? ''));
  if (urgent.length === 0) return [];
  const pass = await lastFinishedPass(projectId);
  if (pass?.closeReason !== 'turn_ended' || pass.dispatched > 0) return [];
  const ids = urgent.map((a) => a.issueId);
  const [decisions, ready] = await Promise.all([reasonedDecisionsOn(ids), readSinceReady(ids)]);
  return silentlyPassedOver(admissible, pass, decisions, ready);
}
