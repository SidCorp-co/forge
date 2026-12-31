/** Whether a wedge candidate's work already landed (ISS-564), and the landed work its master owes a
 *  move. Landed work is not handed back to be dispatched again: no status moves by itself, so the
 *  agent owing it moves it to `awaiting_release` (REQ-45 BC-1, BC-7; issue-delivery `rule-wedge`). */

import { sql } from 'drizzle-orm';
import { type Db, db, type Tx } from '../db/client.js';
import { uuidArray } from '../db/raw-sql.js';
import {
  activeIssuePrefix,
  issueWorkInFlightSql,
  mergeNotRecorded,
  mergeSinceLastReopenSql,
  reasonedDecisionsOn,
} from '../issues/index.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { readWedgeLease, wedgeLeaseHoldsTheIssue, wedgeLeftLandedMarker } from './wedge-lease.js';

/** The mark the landed work stands on. */
export type LandedWork = {
  mergedAt: Date;
  commit: string | null;
  landing: string | null;
};

/**
 * The issue's mark, where it is this round's and the move to `awaiting_release` would take it; null
 * otherwise. A mark the issue was reopened after is the round a failing verdict sent back, so it
 * is not this round's landing. A mark that guard refuses (a design approval's stamp, a local mark
 * on a project only its host's merge lands) is not ready for release either
 * (`issues/merged-at.ts:mergeNotRecorded`).
 */
export async function landedWorkStands(
  executor: Db | Tx,
  issueId: string,
): Promise<LandedWork | null> {
  const marked = (await landedMarksOf(executor, [issueId])).get(issueId);
  return marked && (await markRecorded(executor, issueId)) ? marked : null;
}

export async function landedMarksOf(
  executor: Db | Tx,
  issueIds: readonly string[],
): Promise<Map<string, LandedWork>> {
  if (issueIds.length === 0) return new Map();
  const rows = (await executor.execute(sql`
    SELECT i.id, i.merged_at, i.merged_commit_sha, i.merged_landing
      FROM issues i
     WHERE i.id = ANY(${uuidArray(issueIds)})
       AND ${mergeSinceLastReopenSql(sql`i`)}
  `)) as unknown as Array<{
    id: string;
    merged_at: Date | string;
    merged_commit_sha: string | null;
    merged_landing: string | null;
  }>;
  return new Map(
    rows.map((row) => [
      row.id,
      {
        mergedAt: new Date(row.merged_at),
        commit: nonEmpty(row.merged_commit_sha),
        landing: nonEmpty(row.merged_landing),
      },
    ]),
  );
}

export async function markRecorded(executor: Db | Tx, issueId: string): Promise<boolean> {
  return (await mergeNotRecorded(executor, { issueId, to: 'awaiting_release' })) === null;
}

export async function toldAmong(
  notices: ReadonlyArray<{ issueId: string; marker: string }>,
): Promise<Set<string>> {
  if (notices.length === 0) return new Set();
  const rows = (await db.execute(sql`
    SELECT n.issue_id
      FROM unnest(${uuidArray(notices.map((n) => n.issueId))},
                  ${sql.param(notices.map((n) => n.marker))}::text[]) AS n(issue_id, marker)
     WHERE EXISTS (SELECT 1 FROM comments c
                    WHERE c.issue_id = n.issue_id AND strpos(c.body, n.marker) > 0)
  `)) as unknown as Array<{ issue_id: string }>;
  return new Set(rows.map((r) => r.issue_id));
}

function nonEmpty(value: string | null): string | null {
  return value !== null && value.trim() !== '' ? value : null;
}

/** Landed work its master owes the move to `awaiting_release`. */
export type LandedWorkOwed = {
  issueId: string;
  key: string;
  commit: string | null;
  /** ISO 8601: when the mark stood, so a new mark is new work for the master. */
  mergedAt: string;
  /** `open` for an issue a merge filed (REQ-76 BC-8), which is claimed before it moves; else `in_progress`. */
  status: 'in_progress' | 'open';
  /** Who a standing decision says writes its release record, so the master is not asked to. */
  recordBy?: string;
};

/**
 * The project's `in_progress` issues the wedge pass left because their work landed, which nothing
 * has taken up since: each carries the pass's notice for the mark that stands now, and no job, run
 * or live lease holds it. Its master owes each the move to `awaiting_release` (ISS-564 round 2), and
 * one leaves this list by that move, by a run taking it, or by its mark being cleared or replaced.
 * An `open` issue filed for a merge that landed before it (REQ-76 BC-8) is listed beside them: its
 * work landed before it was filed, so it is owed the same move, after the claim that makes the master
 * its holder. One a reasoned decision recorded since its landing holds (its `until` date not passed,
 * or a condition, or none) is left to that decision (ISS-996): the same `decision` record that
 * answers a steward ask on it answers this move too, and a new landing asks it again.
 * One whose newest `record-by` decision still stands is listed with that name instead, whether it
 * was recorded before the landing or after it (ISS-2392).
 */
export async function landedWorkOwed(projectId: string): Promise<LandedWorkOwed[]> {
  const rows = (await db.execute(sql`
    SELECT i.id, i.iss_seq, i.status,
           (SELECT w.lease FROM issue_work_state w WHERE w.issue_id = i.id) AS lease
      FROM issues i
     WHERE i.project_id = ${projectId}::uuid
       AND (i.status = 'in_progress' OR (i.status = 'open' AND i.detector_key LIKE 'merged/%'))
       AND i.merged_at IS NOT NULL
       AND NOT ${issueWorkInFlightSql({
         issueId: sql`i.id`,
         projectId: sql`i.project_id`,
         issueKey: sql`'ISS-' || i.iss_seq`,
       })}
     ORDER BY i.merged_at, i.id
  `)) as unknown as Array<{
    id: string;
    iss_seq: number;
    status: 'in_progress' | 'open';
    lease: unknown;
  }>;
  if (rows.length === 0) return [];
  const now = new Date();
  const prefix = await activeIssuePrefix(projectId);
  const decided = await reasonedDecisionsOn(rows.map((r) => r.id));
  const heldSince = (issueId: string, landedAt: Date): boolean =>
    decided.some(
      (d) => d.issueId === issueId && d.at >= landedAt && (d.until === null || d.until > now),
    );
  // newest first, so the first `record-by` on an issue is the one that decides
  const writerOf = (issueId: string): string | undefined => {
    const d = decided.find((x) => x.issueId === issueId && x.recordBy);
    return d && (d.until === null || d.until > now) ? d.recordBy : undefined;
  };
  const free = rows.filter((row) => !wedgeLeaseHoldsTheIssue(readWedgeLease(row.lease, now)));
  const marks = await landedMarksOf(
    db,
    free.map((r) => r.id),
  );
  const told = await toldAmong(
    free.flatMap((row) => {
      const landed = marks.get(row.id);
      return row.status === 'in_progress' && landed
        ? [{ issueId: row.id, marker: wedgeLeftLandedMarker(landed) }]
        : [];
    }),
  );
  const owed: LandedWorkOwed[] = [];
  for (const row of free) {
    const landed = marks.get(row.id);
    if (!landed) continue;
    const recordBy = writerOf(row.id);
    const unasked = !told.has(row.id) || heldSince(row.id, landed.mergedAt);
    if (!recordBy && row.status === 'in_progress' && unasked) continue;
    if (!(await markRecorded(db, row.id))) continue;
    owed.push({
      issueId: row.id,
      key: formatIssueRef(prefix, row.iss_seq),
      commit: landed.commit,
      mergedAt: landed.mergedAt.toISOString(),
      status: row.status,
      ...(recordBy ? { recordBy } : {}),
    });
  }
  return owed;
}
