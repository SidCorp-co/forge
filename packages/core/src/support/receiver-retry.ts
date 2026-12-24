// A receiver turn that timed out while its session was reaped (ISS-2161, ISS-2190) is tried again while

import { and, eq, gt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { type ActionRow, insertAction } from './store.js';
import { logger } from '../lib/logger.js';
import { MASTER_POST } from './thread-answer.js';
import { treeFactsOf } from './tree-facts.js';

export function splitOverdue<R extends Pick<ActionRow, 'output'>>(
  rows: readonly R[],
  tries: number,
): { again: R[]; spent: R[] } {
  const again: R[] = [];
  const spent: R[] = [];
  for (const r of rows) {
    const attempt =
      (r.output as { receiver?: { attempt?: number } } | null)?.receiver?.attempt ?? 0;
    (attempt < tries ? again : spent).push(r);
  }
  return { again, spent };
}

export const notStartedBoundMs = (waitMs: number, tries: number): number => waitMs * tries;

const FAILED = sql`(${supportActions.kind} = 'message_in' AND ${supportActions.output}->'receiver'->>'state' = 'failed')`;
const settled = sql`jsonb_set(${supportActions.output}, '{receiver,state}', '"placed"'::jsonb)`;

/**
 * What settles a failed message is a fact that names it (ISS-2190): a room agent's reply, the record of a
 * reply elsewhere, a master's post that lists it in `answers` for a project it was placed on, or a master's
 * post of a project that took an earlier message of the same thread (the owner-side rule). A master post that
 * names nothing settles nothing, so a failed message is never read as answered by a later, unrelated post.
 */
const SETTLES_FAILED = sql`EXISTS (
  SELECT 1 FROM support_actions p
   WHERE p.room_id = m.room_id AND p.thread = m.thread AND p.created_at > m.created_at
     AND (
       (p.kind = 'reply' AND p.actor_kind = 'session')
       OR (p.kind = 'routed' AND p.tool = 'answered_elsewhere')
       OR (p.kind = 'routed' AND p.tool = ${MASTER_POST} AND p.input->>'report' IS NULL AND (
         (jsonb_exists(COALESCE(p.input->'answers', '[]'::jsonb), m.id::text)
          AND (COALESCE(jsonb_array_length(m.output->'voiced'->'projects'), 0) = 0
               OR jsonb_exists(m.output->'voiced'->'projects', COALESCE(p.input->>'for', p.project_id::text))))
         OR EXISTS (
           SELECT 1 FROM support_actions e
            WHERE e.room_id = m.room_id AND e.thread = m.thread AND e.kind = 'message_in'
              AND e.created_at < m.created_at AND e.output->'receiver'->>'state' = 'placed'
              AND jsonb_exists(COALESCE(e.output->'voiced'->'projects', '[]'::jsonb),
                               COALESCE(p.input->>'for', p.project_id::text)))
       ))
     ))`;

export async function settleFailedHandled(now: Date, windowMs: number): Promise<number> {
  const since = gt(supportActions.createdAt, new Date(now.getTime() - windowMs));
  const answered = await db.execute(sql`
    UPDATE support_actions m SET output = jsonb_set(m.output, '{receiver,state}', '"placed"'::jsonb)
    WHERE m.kind = 'message_in' AND m.output->'receiver'->>'state' = 'failed'
      AND m.created_at > ${new Date(now.getTime() - windowMs).toISOString()}
      AND ${SETTLES_FAILED}
    RETURNING m.id`);
  const failed = await db
    .select()
    .from(supportActions)
    .where(
      and(
        FAILED,
        since,
        sql`${supportActions.conversationId} IS NOT NULL`,
        sql`${supportActions.externalId} IS NOT NULL`,
      ),
    )
    .limit(200);
  const facts = await treeFactsOf(
    failed.map((r) => ({ conversation: String(r.conversationId), external: String(r.externalId) })),
  );
  const placed = failed.filter((r) => facts.get(`${r.conversationId}|${r.externalId}`)?.placed);
  for (const r of placed)
    await db
      .update(supportActions)
      .set({ output: settled })
      .where(and(eq(supportActions.id, r.id), FAILED));
  return (answered as unknown as unknown[]).length + placed.length;
}

/** How many times a failed, still unsettled message is put back to the receiver before it stays visibly failed. */
export const REPLACE_TRIES = 2;

/**
 * A failure leads to another placement (ISS-2190): a failed message nothing settled, one wait after it failed,
 * goes back to `pending` for the receiver, up to REPLACE_TRIES times. Past that it stays `failed`, marked
 * `exhausted`, and the room health line keeps naming it (RECEIVER_UNPLACED) — never a longer wait alone.
 * Returns the ids put back and the ids that ran out.
 */
export async function replaceFailed(
  now: Date,
  windowMs: number,
  waitMs: number,
): Promise<{ replaced: string[]; exhausted: string[] }> {
  const replaced = await db.execute(sql`
    UPDATE support_actions m SET output = jsonb_set(m.output, '{receiver}',
      (m.output->'receiver') || jsonb_build_object('state', 'pending', 'attempt', 0, 'at', ${now.toISOString()}::text,
        'replaced', COALESCE((m.output->'receiver'->>'replaced')::int, 0) + 1))
    WHERE m.kind = 'message_in' AND m.output->'receiver'->>'state' = 'failed'
      AND m.conversation_id IS NOT NULL
      AND m.created_at > ${new Date(now.getTime() - windowMs).toISOString()}
      AND (m.output->'receiver'->>'at') < ${new Date(now.getTime() - waitMs).toISOString()}
      AND COALESCE((m.output->'receiver'->>'replaced')::int, 0) < ${REPLACE_TRIES}
      AND NOT ${SETTLES_FAILED}
    RETURNING m.id`);
  const spent = await db.execute(sql`
    UPDATE support_actions m SET output = jsonb_set(m.output, '{receiver,exhausted}', 'true'::jsonb)
    WHERE m.kind = 'message_in' AND m.output->'receiver'->>'state' = 'failed'
      AND m.created_at > ${new Date(now.getTime() - windowMs).toISOString()}
      AND COALESCE((m.output->'receiver'->>'replaced')::int, 0) >= ${REPLACE_TRIES}
      AND m.output->'receiver'->>'exhausted' IS NULL
      AND NOT ${SETTLES_FAILED}
    RETURNING m.id, m.room_id, m.project_id, m.thread, m.conversation_id`);
  const ids = (rows: unknown) => (rows as Array<{ id: string }>).map((r) => r.id);
  for (const r of spent as unknown as Array<Record<string, string | null>>) {
    logger.error(
      { messageId: r.id, roomId: r.room_id, thread: r.thread },
      `support: a failed message was put back to the receiver ${REPLACE_TRIES} times and is still unplaced`,
    );
    await insertAction({
      roomId: String(r.room_id),
      projectId: String(r.project_id),
      conversationId: r.conversation_id ?? null,
      thread: String(r.thread),
      kind: 'refused',
      actorKind: 'core',
      tool: 'receiver_failed',
      input: { messages: [r.id] },
      output: { code: 'RECEIVER_RETRIES_SPENT', tries: REPLACE_TRIES, posted: false },
    });
  }
  return { replaced: ids(replaced), exhausted: ids(spent) };
}
