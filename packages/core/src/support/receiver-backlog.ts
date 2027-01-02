// A quiet thread's oldest unplaced messages go back to the receiver until placed or marked (ISS-2111 c14).

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { logger } from '../lib/logger.js';
import { insertAction } from './store.js';

export const BACKLOG_PER_THREAD = 3;
export const BACKLOG_TRIES = 3;
export const BACKLOG_HORIZON_MS = 24 * 60 * 60_000;
export const BACKLOG_MARKED_TOOL = 'receiver_backlog';

const UNPLACED = sql`
  m.kind = 'message_in' AND m.actor_kind = 'member' AND m.conversation_id IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM conversation_messages cm
     WHERE cm.conversation_id = m.conversation_id AND cm.external_id = m.external_id AND cm.role = 'user'
       AND NOT EXISTS (SELECT 1 FROM conversation_placements p WHERE p.message_id = cm.id))
  AND COALESCE(m.output->'receiver'->>'state', '') NOT IN ('queued', 'pending', 'receiving')
  AND m.output->'receiver'->>'backlog' IS NULL`;

const TRIES = sql`COALESCE((m.output->'receiver'->>'backlogTries')::int, 0)`;

export async function offerUnplacedBacklog(
  now: Date,
  olderThanMs: number,
  waitMs: number,
): Promise<{ offered: string[]; marked: string[] }> {
  const before = new Date(now.getTime() - olderThanMs).toISOString();
  const rested = new Date(now.getTime() - waitMs).toISOString();
  const horizon = new Date(now.getTime() - BACKLOG_HORIZON_MS).toISOString();
  const spent = (await db.execute(sql`
    UPDATE support_actions m SET output = jsonb_set(COALESCE(m.output, '{}'::jsonb), '{receiver}',
      COALESCE(m.output->'receiver', '{}'::jsonb) || jsonb_build_object('backlog', 'marked'))
     WHERE ${UNPLACED} AND m.created_at < ${before} AND m.created_at > ${horizon}
       AND (${TRIES} >= ${BACKLOG_TRIES} OR m.output->'receiver'->>'exhausted' = 'true')
    RETURNING m.id, m.room_id, m.project_id, m.conversation_id, m.thread`)) as unknown as Array<{
    id: string;
    room_id: string;
    project_id: string;
    conversation_id: string | null;
    thread: string;
  }>;
  for (const r of spent) {
    logger.error(
      { messageId: r.id, roomId: r.room_id, thread: r.thread },
      `support: an unplaced message was offered to the receiver ${BACKLOG_TRIES} times and is marked out of the backlog`,
    );
    await insertAction({
      roomId: r.room_id,
      projectId: r.project_id,
      conversationId: r.conversation_id,
      thread: r.thread,
      kind: 'refused',
      actorKind: 'core',
      tool: BACKLOG_MARKED_TOOL,
      input: { messages: [r.id] },
      output: { code: 'RECEIVER_BACKLOG_MARKED', tries: BACKLOG_TRIES, posted: false },
    });
  }
  const offered = (await db.execute(sql`
    WITH oldest AS (
      SELECT m.id, row_number() OVER (PARTITION BY m.conversation_id ORDER BY m.created_at, m.id) AS n
        FROM support_actions m
       WHERE ${UNPLACED} AND m.created_at < ${before} AND m.created_at > ${horizon}
         AND ${TRIES} < ${BACKLOG_TRIES}
         AND COALESCE(m.output->'receiver'->>'exhausted', '') <> 'true'
         AND COALESCE(m.output->'receiver'->>'at', '') < ${rested}
         AND NOT EXISTS (
           SELECT 1 FROM support_actions o
            WHERE o.conversation_id = m.conversation_id AND o.kind = 'message_in'
              AND o.output->'receiver'->>'state' IN ('queued', 'pending', 'receiving')))
    UPDATE support_actions m SET output = jsonb_set(COALESCE(m.output, '{}'::jsonb), '{receiver}',
      COALESCE(m.output->'receiver', '{}'::jsonb) || jsonb_build_object(
        'state', 'pending', 'attempt', 0, 'at', ${now.toISOString()}::text,
        'cause', 'unplaced backlog',
        'backlogTries', ${TRIES} + CASE WHEN m.output->'receiver'->>'down' = 'true' THEN 0 ELSE 1 END))
      FROM oldest
     WHERE m.id = oldest.id AND oldest.n <= ${BACKLOG_PER_THREAD}
    RETURNING m.id`)) as unknown as Array<{ id: string }>;
  return { offered: offered.map((r) => r.id), marked: spent.map((r) => r.id) };
}

export async function markedOutOfBacklog(conversation: string): Promise<Set<string>> {
  const rows = (await db.execute(sql`
    SELECT cm.id FROM conversation_messages cm
      JOIN support_actions m ON m.conversation_id = cm.conversation_id AND m.external_id = cm.external_id
     WHERE cm.conversation_id = ${conversation} AND m.kind = 'message_in'
       AND m.output->'receiver'->>'backlog' = 'marked'`)) as unknown as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}
