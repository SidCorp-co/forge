import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { decisionWrittenBetween } from '../issues/index.js';

/**
 * The record the owed read writes for itself when a room message passes its status mark
 * (`support/master-voice-status.ts:recordStatusDue`): no owed part reads it, so it outdates no keep.
 * Counted, a composition that wrote one outdated its own keep, and the first read after a restart
 * read the room parts again in the request instead of the boot composition (ISS-2304 c2).
 */
export const STATUS_DUE_TOOL = 'status_due';

export const OWED_WRITTEN_TABLES = [
  'issues',
  'activity_log',
  'comments',
  'support_actions',
] as const;

// a decision (`issues/decided-since.ts`), an issue's move or mark, a comment or a room action since `since`; a write to OWED_WRITTEN_TABLES starts the recompose (ISS-2304 r13, r14)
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
                  AND s.created_at > ${from}::timestamptz AND s.created_at <= ${to}::timestamptz
                  AND s.tool IS DISTINCT FROM ${STATUS_DUE_TOOL})
             AS written
    `),
  ]);
  if (decided) return true;
  return (rows as unknown as Array<{ written: boolean }>)[0]?.written === true;
}

export async function roomWrittenBetween(
  projectId: string,
  since: Date,
  until: Date,
): Promise<boolean> {
  if (since >= until) return false;
  const rows = await db.execute(sql`
    SELECT EXISTS (
             SELECT 1 FROM support_actions s
              WHERE s.project_id = ${projectId}::uuid
                AND s.created_at > ${since.toISOString()}::timestamptz
                AND s.created_at <= ${until.toISOString()}::timestamptz
                AND s.tool IS DISTINCT FROM ${STATUS_DUE_TOOL})
           AS written
  `);
  return (rows as unknown as Array<{ written: boolean }>)[0]?.written === true;
}

export const ROOM_ASK_TRANSACTION_START_SLACK_MS = 5_000;

export async function roomAskSince(projectId: string, since: Date): Promise<boolean> {
  const rows = await db.execute(sql`
    SELECT EXISTS (
             SELECT 1 FROM pipeline_outbox o
              WHERE o.type = 'roomAsk.asked'
                AND o.project_id = ${projectId}::uuid
                AND o.created_at > ${new Date(since.getTime() - ROOM_ASK_TRANSACTION_START_SLACK_MS).toISOString()}::timestamptz)
           AS asked
  `);
  return (rows as unknown as Array<{ asked: boolean }>)[0]?.asked === true;
}
