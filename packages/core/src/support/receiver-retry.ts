// A receiver turn that timed out while its session was reaped (ISS-2161, ISS-2190) is tried again while
// tries are left, then handed on failed: `again` goes back to pending for the next placed session, `spent`
// is the rest. A message failed and then answered or placed is settled to `placed` on the next sweep tick,
// so the room's RECEIVER_UNPLACED health line (`health.ts:unplacedByReceiverOf`) counts only rows still failed.

import { and, eq, gt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import type { ActionRow } from './store.js';
import { answersThread } from './thread-answer.js';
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

/** How long a message nobody could start a receiver turn for keeps waiting for a box: one wait per try. */
export const notStartedBoundMs = (waitMs: number, tries: number): number => waitMs * tries;

const FAILED = sql`(${supportActions.kind} = 'message_in' AND ${supportActions.output}->'receiver'->>'state' = 'failed')`;
const settled = sql`jsonb_set(${supportActions.output}, '{receiver,state}', '"placed"'::jsonb)`;

/** Moves each failed message of the window that was answered or placed since to `placed`; returns how many. */
export async function settleFailedHandled(now: Date, windowMs: number): Promise<number> {
  const since = gt(supportActions.createdAt, new Date(now.getTime() - windowMs));
  const answered = await db.execute(sql`
    UPDATE support_actions m SET output = jsonb_set(m.output, '{receiver,state}', '"placed"'::jsonb)
    WHERE m.kind = 'message_in' AND m.output->'receiver'->>'state' = 'failed'
      AND m.created_at > ${new Date(now.getTime() - windowMs).toISOString()}
      AND EXISTS (SELECT 1 FROM support_actions WHERE ${answersThread}
        AND support_actions.room_id = m.room_id AND support_actions.thread = m.thread
        AND support_actions.created_at > m.created_at)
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
