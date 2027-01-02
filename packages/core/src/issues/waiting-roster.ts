import { and, asc, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { flatRows } from '../db/flat-rows.js';
import { inIds, uuidArray } from '../db/raw-sql.js';
import { rowsPerProject } from '../db/read-memo.js';
import { issues } from '../db/schema.js';
import { releaseRunsHoldingSql } from './release-evidence.js';
import {
  closedMetInScopeSql,
  droppedFromDraftSql,
  landedUnclaimedSql,
} from './waiting-for-release.js';

export interface WaitingRow {
  id: string;
  projectId: string;
  issSeq: number;
  status: string;
  claimed: boolean;
  landed: boolean;
  notesOwed: boolean;
  category: string | null;
}

/** Read once a request for every reader; asked a row at a time, which rosters hold each closed issue was the costliest read of a master's owed work (ISS-2304). */
export function waitingRows(projectId: string): Promise<WaitingRow[]> {
  return rowsPerProject('waitingRows', projectId, readWaiting, (r) => r.projectId);
}

async function readWaiting(projectIds: readonly string[]): Promise<WaitingRow[]> {
  const fields = {
    id: issues.id,
    projectId: issues.projectId,
    issSeq: issues.issSeq,
    status: issues.status,
    claimed: sql<boolean>`(${issues.releaseBatchRunId} IS NOT NULL)`,
    landed: sql<boolean>`(${issues.mergedAt} IS NOT NULL)`,
    notesOwed: sql<boolean>`(${issues.releaseNotes} IS NULL OR ${issues.releaseNotes} = 'null'::jsonb)`,
    category: issues.category,
  };
  const rows = await flatRows(
    fields,
    db
      .select(fields)
      .from(issues)
      .where(
        and(
          inIds(issues.projectId, projectIds),
          sql`(${issues}.status = 'awaiting_release' OR ${landedUnclaimedSql(sql`${issues}`)} OR ${closedMetInScopeSql(sql`${issues}`)})`,
          sql`NOT ${droppedFromDraftSql(sql`${issues}`)}`,
        ),
      )
      .orderBy(sql`${issues.mergedAt} ASC NULLS LAST`, asc(issues.id)),
  );
  const closed = rows.filter((r) => r.status === 'closed').map((r) => r.id);
  if (closed.length === 0) return rows;
  const held = (await db.execute(sql`
    SELECT h.issue_id, h.project_id
      FROM (${releaseRunsHoldingSql(closed, sql`ANY(${uuidArray(projectIds)})`)}) h`)) as unknown as {
    issue_id: string;
    project_id: string;
  }[];
  const shipped = new Set([...held].map((h) => `${h.issue_id}|${h.project_id}`));
  return rows.filter((r) => !shipped.has(`${r.id}|${r.projectId}`));
}

export async function waitingIssueIds(projectId: string): Promise<string[]> {
  const rows = await waitingRows(projectId);
  return rows.filter((r) => !r.claimed).map((r) => r.id);
}
