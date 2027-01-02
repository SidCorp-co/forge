import { and, asc, eq, inArray, isNull, lt, type SQL, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { lockXact } from '../lib/advisory-lock.js';
import type { ActionRow } from './store.js';

export type ReceiverState = 'queued' | 'pending' | 'receiving' | 'placed' | 'failed';

export interface ReceiverMark {
  state: ReceiverState;
  attempt: number;
  at: string;
  sessionId?: string;
  cause?: string;
  replaced?: number;
  exhausted?: boolean;
  backlogTries?: number;
  /** The last turn failed as a whole (`receiver-cause.ts:receiverDown`): no retry of the message is spent. */
  down?: boolean;
}

const STATE = sql`(${supportActions.output}->'receiver'->>'state')`;

const IN_RECEIVER: SQL = sql`COALESCE(${STATE}, '') IN ('pending', 'receiving')`;

export const RECEIVER_HOLD_MS = 45_000;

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

const QUEUED_ROW: SQL = sql`(${supportActions.kind} = 'message_in' AND ${STATE} = 'queued')`;

export const COLLECT_CHUNK = 10;

// a collected message is history: placing it wakes no master, as the backlog's does (receiver.ts:fromBacklog)
const collectedMark = sql`jsonb_build_object(
  'collected', COALESCE((${supportActions.output}->'receiver'->>'collected')::int, 0) + 1,
  'backlogTries', GREATEST(COALESCE((${supportActions.output}->'receiver'->>'backlogTries')::int, 0), 1))`;

export async function queueCollected(
  tx: Tx,
  ids: readonly string[],
  now: Date = new Date(),
): Promise<number> {
  if (ids.length === 0) return 0;
  const rows = await tx
    .update(supportActions)
    .set({
      output: sql`jsonb_set(COALESCE(${supportActions.output}, '{}'::jsonb) - 'voiced', '{receiver}', ${JSON.stringify({ state: 'queued', attempt: 0, at: now.toISOString() })}::jsonb || ${collectedMark})`,
    })
    .where(
      and(
        inArray(supportActions.id, [...ids]),
        sql`COALESCE(${STATE}, '') NOT IN ('queued', 'pending', 'receiving')`,
      ),
    )
    .returning({ id: supportActions.id });
  return rows.length;
}

// one chunk of ONE thread (the oldest queued), and only while the room has nothing waiting
export async function promoteQueued(roomId: string, now: Date = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    await lockXact(tx, 'supportRoom', `receiver:${roomId}`);
    const ofRoom = eq(supportActions.roomId, roomId);
    const [busy] = await tx
      .select({ id: supportActions.id })
      .from(supportActions)
      .where(and(ofRoom, WAITING_ROW))
      .limit(1);
    if (busy) return 0;
    const [oldest] = await tx
      .select({ conversationId: supportActions.conversationId })
      .from(supportActions)
      .where(and(ofRoom, QUEUED_ROW))
      .orderBy(asc(supportActions.createdAt))
      .limit(1);
    if (!oldest?.conversationId) return 0;
    const chunk = await tx
      .select({ id: supportActions.id })
      .from(supportActions)
      .where(and(ofRoom, QUEUED_ROW, eq(supportActions.conversationId, oldest.conversationId)))
      .orderBy(asc(supportActions.createdAt))
      .limit(COLLECT_CHUNK);
    const rows = await tx
      .update(supportActions)
      .set({ output: marked({ state: 'pending' }, now) })
      .where(
        inArray(
          supportActions.id,
          chunk.map((r) => r.id),
        ),
      )
      .returning({ id: supportActions.id });
    return rows.length;
  });
}

export async function pendingRooms(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ roomId: supportActions.roomId })
    .from(supportActions)
    .where(
      and(sql`(${supportActions.kind} = 'message_in')`, sql`${STATE} IN ('pending', 'queued')`),
    );
  return rows.map((r) => r.roomId);
}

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
