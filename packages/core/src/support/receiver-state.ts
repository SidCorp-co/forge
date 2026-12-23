import { and, asc, eq, inArray, isNull, lt, type SQL, sql } from 'drizzle-orm';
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

/**
 * How long a member's message waits for its placement before whoever answers it is handed it unplaced
 * (ISS-2111, criterion 7): the reply never waits longer on the receiver, and the placement catches up.
 */
export const RECEIVER_HOLD_MS = 45_000;

/** In the receiver and still within its hold: the one state a message is kept back from whoever answers it. */
const HELD_BACK: SQL = sql`(${IN_RECEIVER} AND ${supportActions.createdAt} > now() - (${RECEIVER_HOLD_MS / 1000}::int * interval '1 second'))`;
export const NOT_IN_RECEIVER: SQL = sql`NOT (${HELD_BACK})`;

export const HANDED_ON: SQL = sql`(${supportActions.kind} = 'message_in' AND ${supportActions.deliveredAt} IS NULL AND ${NOT_IN_RECEIVER})`;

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

/** Every waiting message of a room, whichever thread: one channel, one receiver turn at a time. */
export async function claimForReceiver(
  roomId: string,
  now: Date = new Date(),
): Promise<ActionRow[]> {
  return db.transaction(async (tx) => {
    await lockXact(tx, 'supportRoom', `receiver:${roomId}`);
    const ofRoom = eq(supportActions.roomId, roomId);
    const [running] = await tx
      .select({ id: supportActions.id })
      .from(supportActions)
      .where(and(ofRoom, WAITING_ROW, sql`${STATE} = 'receiving'`))
      .limit(1);
    if (running) return [];
    const attempt = sql`(COALESCE((${supportActions.output}->'receiver'->>'attempt')::int, 0) + 1)`;
    const rows = await tx
      .update(supportActions)
      .set({
        output: sql`jsonb_set(${marked({ state: 'receiving' }, now)}, '{receiver,attempt}', to_jsonb(${attempt}))`,
      })
      .where(and(ofRoom, WAITING_ROW, sql`${STATE} = 'pending'`))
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

export async function pendingRooms(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ roomId: supportActions.roomId })
    .from(supportActions)
    .where(and(WAITING_ROW, sql`${STATE} = 'pending'`));
  return rows.map((r) => r.roomId);
}

/** Messages still in the receiver past their hold: handed on unplaced, their placement still to come. */
export async function heldPast(before: Date): Promise<ActionRow[]> {
  return db
    .select()
    .from(supportActions)
    .where(
      and(WAITING_ROW, lt(supportActions.createdAt, before), isNull(supportActions.deliveredAt)),
    )
    .orderBy(asc(supportActions.createdAt))
    .limit(200);
}
