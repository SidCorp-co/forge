// The roster of what waits for a release on a project (`waiting-for-release.ts:waitingForReleaseSql`,
// unclaimed by any release run): what a cut, the draft and the sweep carry, and what a feedback item's
// release leg reads who owes its cut over (ISS-1244), one read for all of them.

import { and, asc, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsPerProject } from '../db/read-memo.js';
import { issues } from '../db/schema.js';
import { waitingForReleaseSql } from './waiting-for-release.js';

export interface WaitingRow {
  id: string;
  projectId: string;
  issSeq: number;
  status: string;
  claimed: boolean;
  landed: boolean;
  notesOwed: boolean;
}

/**
 * Every issue of this project waiting for a release, oldest merge first. The predicate reads each
 * closed issue's releases, the costliest read of a master's owed work, so the roster, the release
 * notes owed, the landed rows and the feedback carriers all take it from this one read (ISS-2304).
 */
export function waitingRows(projectId: string): Promise<WaitingRow[]> {
  return rowsPerProject(
    'waitingRows',
    projectId,
    (ids) =>
      db
        .select({
          id: issues.id,
          projectId: issues.projectId,
          issSeq: issues.issSeq,
          status: issues.status,
          claimed: sql<boolean>`(${issues.releaseBatchRunId} IS NOT NULL)`,
          landed: sql<boolean>`(${issues.mergedAt} IS NOT NULL)`,
          notesOwed: sql<boolean>`(${issues.releaseNotes} IS NULL OR ${issues.releaseNotes} = 'null'::jsonb)`,
        })
        .from(issues)
        .where(and(inArray(issues.projectId, [...ids]), waitingForReleaseSql(sql`${issues}`)))
        .orderBy(sql`${issues.mergedAt} ASC NULLS LAST`, asc(issues.id)),
    (r) => r.projectId,
  );
}

export async function waitingIssueIds(projectId: string): Promise<string[]> {
  const rows = await waitingRows(projectId);
  return rows.filter((r) => !r.claimed).map((r) => r.id);
}
