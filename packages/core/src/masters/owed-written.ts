import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { decisionWrittenBetween } from '../issues/index.js';

/** The tables {@link owedWrittenBetween} reads a write from: a write to one starts the recompose (`owed-cache.ts:owedWriteLanded`). */
export const OWED_WRITTEN_TABLES = [
  'issues',
  'activity_log',
  'comments',
  'support_actions',
] as const;

/**
 * Whether anything a master writes that changes what it owes landed on the project after `since`
 * and no later than `until` (ISS-2304 r13): beside a decision (`issues/decided-since.ts`), an
 * issue's move or mark (its row and its activity log), a comment on one of its issues, and a room
 * post, settle or message (`support_actions`). The owed read is not answered from a kept
 * composition older than such a write.
 */
export async function owedWrittenBetween(
  projectId: string,
  since: Date,
  until: Date,
): Promise<boolean> {
  if (since >= until) return false;
  const from = since.toISOString();
  const to = until.toISOString();
  const [decided, rows] = await Promise.all([
    decisionWrittenBetween(projectId, since, until),
    db.execute(sql`
      SELECT EXISTS (
               SELECT 1 FROM issues i
                WHERE i.project_id = ${projectId}::uuid
                  AND i.updated_at > ${from}::timestamptz AND i.updated_at <= ${to}::timestamptz)
          OR EXISTS (
               SELECT 1 FROM activity_log a JOIN issues i ON i.id = a.issue_id
                WHERE a.created_at > ${from}::timestamptz AND a.created_at <= ${to}::timestamptz
                  AND i.project_id = ${projectId}::uuid)
          OR EXISTS (
               SELECT 1 FROM comments c JOIN issues i ON i.id = c.issue_id
                WHERE c.created_at > ${from}::timestamptz AND c.created_at <= ${to}::timestamptz
                  AND i.project_id = ${projectId}::uuid)
          OR EXISTS (
               SELECT 1 FROM support_actions s
                WHERE s.project_id = ${projectId}::uuid
                  AND s.created_at > ${from}::timestamptz AND s.created_at <= ${to}::timestamptz)
             AS written
    `),
  ]);
  if (decided) return true;
  return (rows as unknown as Array<{ written: boolean }>)[0]?.written === true;
}
