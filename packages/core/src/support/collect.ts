import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { receiveChannel } from './receiver.js';
import { queueCollected } from './receiver-state.js';
import type { RoomRow } from './store.js';
import { treeFactsOf } from './tree-facts.js';

export const COLLECT_MAX_DAYS = 31;

export interface CollectWindow {
  since: Date;
  until: Date;
}

export interface CollectRead {
  window: { since: string; until: string };
  unplaced: number;
  heldForLive: number;
  inReceiver: number;
  threads: { thread: string; conversation: string; unplaced: number }[];
}

export function collectWindowRefusal(w: CollectWindow): string | null {
  if (!(w.since < w.until))
    return `the window is empty: since ${w.since.toISOString()} is not before until ${w.until.toISOString()}`;
  if (w.until.getTime() - w.since.getTime() > COLLECT_MAX_DAYS * 86_400_000) {
    return `the window is longer than ${COLLECT_MAX_DAYS} days: collect it in windows of at most ${COLLECT_MAX_DAYS} days`;
  }
  return null;
}

const WHEN = sql`COALESCE((${supportActions.input}->>'ts')::timestamptz, ${supportActions.createdAt})`;

async function unplacedRowsOf(room: RoomRow, w: CollectWindow) {
  const rows = await db
    .select()
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        sql`${supportActions.conversationId} IS NOT NULL AND ${supportActions.externalId} IS NOT NULL`,
        sql`NOT COALESCE((${supportActions.input}->>'context')::boolean, false)`,
        sql`${WHEN} >= ${w.since.toISOString()}::timestamptz`,
        sql`${WHEN} <= ${w.until.toISOString()}::timestamptz`,
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  const facts = await treeFactsOf(
    rows.flatMap((r) =>
      r.conversationId && r.externalId
        ? [{ conversation: r.conversationId, external: r.externalId }]
        : [],
    ),
  );
  return rows.filter((r) => {
    const f = facts.get(`${r.conversationId}|${r.externalId}`);
    return f !== undefined && !f.placed;
  });
}

const stateOf = (r: { output: unknown }): string | undefined =>
  (r.output as { receiver?: { state?: string } } | null)?.receiver?.state;

export async function readCollect(room: RoomRow, w: CollectWindow): Promise<CollectRead> {
  const rows = await unplacedRowsOf(room, w);
  const byThread = new Map<string, { thread: string; conversation: string; unplaced: number }>();
  let heldForLive = 0;
  let inReceiver = 0;
  let unplaced = 0;
  for (const r of rows) {
    if (r.deliveredAt === null) {
      heldForLive++;
      continue;
    }
    unplaced++;
    const state = stateOf(r);
    if (state === 'pending' || state === 'receiving' || state === 'queued') inReceiver++;
    const key = r.conversationId ?? r.thread;
    const t = byThread.get(key) ?? {
      thread: r.thread,
      conversation: r.conversationId ?? '',
      unplaced: 0,
    };
    t.unplaced++;
    byThread.set(key, t);
  }
  return {
    window: { since: w.since.toISOString(), until: w.until.toISOString() },
    unplaced,
    heldForLive,
    inReceiver,
    threads: [...byThread.values()],
  };
}

export async function collectWindow(
  room: RoomRow,
  w: CollectWindow,
): Promise<CollectRead & { queued: number }> {
  const rows = (await unplacedRowsOf(room, w)).filter((r) => r.deliveredAt !== null);
  const queued = await db.transaction((tx) =>
    queueCollected(
      tx,
      rows.map((r) => r.id),
    ),
  );
  if (queued > 0) await receiveChannel(room.id);
  return { ...(await readCollect(room, w)), queued };
}
