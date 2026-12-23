import { and, asc, eq, inArray, lt, type SQL, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { lockXact } from '../lib/advisory-lock.js';
import type { ActionRow } from './store.js';

export type ReceiverState = 'pending' | 'receiving' | 'placed' | 'failed';

export interface ReceiverMark {
  state: ReceiverState;
  attempt: number;
  at: string;
  sessionId?: string;
  cause?: string;
}

const STATE = sql`(${supportActions.output}->'receiver'->>'state')`;

const IN_RECEIVER: SQL = sql`COALESCE(${STATE}, '') IN ('pending', 'receiving')`;
export const NOT_IN_RECEIVER: SQL = sql`NOT (${IN_RECEIVER})`;

// what a replay noted beside a member's message goes with it (ISS-952), so it waits out the receiver
// until one member's message of the room is handed on
const NOTE_HELD: SQL = sql`(${supportActions.actorKind} = 'core' AND ${supportActions.externalId} LIKE 'replay-context:%'
  AND EXISTS (SELECT 1 FROM support_actions w WHERE w.room_id = ${supportActions.roomId} AND w.kind = 'message_in'
    AND w.output->'receiver'->>'state' IN ('pending', 'receiving'))
  AND NOT EXISTS (SELECT 1 FROM support_actions h WHERE h.room_id = ${supportActions.roomId} AND h.kind = 'message_in'
    AND h.actor_kind = 'member' AND h.delivered_at IS NULL
    AND COALESCE(h.output->'receiver'->>'state', '') NOT IN ('pending', 'receiving')))`;
export const NOT_HELD: SQL = sql`(${NOT_IN_RECEIVER} AND NOT COALESCE(${NOTE_HELD}, false))`;
export const HANDED_ON: SQL = sql`(${supportActions.kind} = 'message_in' AND ${supportActions.deliveredAt} IS NULL AND ${NOT_HELD})`;

const WAITING_ROW: SQL = sql`(${supportActions.kind} = 'message_in' AND ${supportActions.output}->'receiver'->>'state' IN ('pending', 'receiving'))`;

export const pendingMark = (now: Date = new Date()): { receiver: ReceiverMark } => ({
  receiver: { state: 'pending', attempt: 0, at: now.toISOString() },
});

export function receiverMarkOf(output: unknown): ReceiverMark | null {
  const mark = (output as { receiver?: Partial<ReceiverMark> } | null)?.receiver;
  return mark && typeof mark.state === 'string' ? (mark as ReceiverMark) : null;
}

const marked = (patch: Partial<ReceiverMark>, now: Date) =>
  sql`jsonb_set(COALESCE(${supportActions.output}, '{}'::jsonb), '{receiver}',
    COALESCE(${supportActions.output}->'receiver', '{}'::jsonb) || ${JSON.stringify({ ...patch, at: now.toISOString() })}::jsonb)`;

const oldestFirst = (rows: ActionRow[]) =>
  rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

export async function claimForReceiver(
  conversationId: string,
  now: Date = new Date(),
): Promise<ActionRow[]> {
  return db.transaction(async (tx) => {
    await lockXact(tx, 'supportRoom', `receiver:${conversationId}`);
    const ofThread = eq(supportActions.conversationId, conversationId);
    const [running] = await tx
      .select({ id: supportActions.id })
      .from(supportActions)
      .where(and(ofThread, WAITING_ROW, sql`${STATE} = 'receiving'`))
      .limit(1);
    if (running) return [];
    const attempt = sql`(COALESCE((${supportActions.output}->'receiver'->>'attempt')::int, 0) + 1)`;
    const rows = await tx
      .update(supportActions)
      .set({
        output: sql`jsonb_set(${marked({ state: 'receiving' }, now)}, '{receiver,attempt}', to_jsonb(${attempt}))`,
      })
      .where(and(ofThread, WAITING_ROW, sql`${STATE} = 'pending'`))
      .returning();
    return oldestFirst(rows);
  });
}

export async function moveReceived(
  tx: Tx,
  ids: readonly string[],
  patch: Partial<ReceiverMark> & { state: ReceiverState },
  now: Date = new Date(),
): Promise<ActionRow[]> {
  if (ids.length === 0) return [];
  const rows = await tx
    .update(supportActions)
    .set({ output: marked(patch, now) })
    .where(and(inArray(supportActions.id, [...ids]), IN_RECEIVER))
    .returning();
  return oldestFirst(rows);
}

export async function receivingRows(ids: readonly string[]): Promise<ActionRow[]> {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(supportActions)
    .where(and(inArray(supportActions.id, [...ids]), sql`${STATE} = 'receiving'`))
    .orderBy(asc(supportActions.createdAt));
}

export async function receiverOverdue(before: Date): Promise<ActionRow[]> {
  return db
    .select()
    .from(supportActions)
    .where(
      and(
        WAITING_ROW,
        lt(sql`(${supportActions.output}->'receiver'->>'at')`, before.toISOString()),
      ),
    )
    .orderBy(asc(supportActions.createdAt))
    .limit(200);
}

export async function pendingConversations(): Promise<{ roomId: string; conversation: string }[]> {
  const rows = await db
    .selectDistinct({
      roomId: supportActions.roomId,
      conversation: supportActions.conversationId,
    })
    .from(supportActions)
    .where(and(WAITING_ROW, sql`${STATE} = 'pending'`));
  return rows.flatMap((r) =>
    r.conversation ? [{ roomId: r.roomId, conversation: r.conversation }] : [],
  );
}
