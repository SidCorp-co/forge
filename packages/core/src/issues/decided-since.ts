import { recordAction } from '@forge/contracts/record-events';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';

/**
 * Whether a decision was written on any item of the project (an issue's record, or the decision
 * comment of a requirement, feedback item or workflow) after `since` and no later than `until`: the
 * master's kept owed reading is older than such a decision and may still name what it holds
 * (ISS-2283 c113).
 */
export async function decisionWrittenBetween(
  projectId: string,
  since: Date,
  until: Date,
): Promise<boolean> {
  if (since >= until) return false;
  const [row] = (await db.execute(sql`
    SELECT EXISTS (
             SELECT 1 FROM activity_log a JOIN issues i ON i.id = a.issue_id
              WHERE a.created_at > ${since.toISOString()}::timestamptz
                AND a.created_at <= ${until.toISOString()}::timestamptz
                AND a.action = ${recordAction('decision')} AND i.project_id = ${projectId}::uuid)
        OR EXISTS (
             SELECT 1 FROM comments c
               LEFT JOIN issues i ON i.id = c.issue_id
               LEFT JOIN requirements r ON r.id = c.requirement_id
               LEFT JOIN feedback f ON f.id = c.feedback_id
               LEFT JOIN project_workflows w ON w.id = c.workflow_id
              WHERE c.intent = 'decision'
                AND c.created_at > ${since.toISOString()}::timestamptz
                AND c.created_at <= ${until.toISOString()}::timestamptz
                AND COALESCE(i.project_id, r.project_id, f.project_id, w.project_id) = ${projectId}::uuid
           ) AS decided
  `)) as unknown as Array<{ decided: boolean }>;
  return row?.decided === true;
}
