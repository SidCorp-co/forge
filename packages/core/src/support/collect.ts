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
  placed: number;
  placedByCollect: number;
  unplaced: number;
  heldForLive: number;
  queued: number;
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

async function windowRowsOf(room: RoomRow, w: CollectWindow) {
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
  const known = rows.flatMap((r) => {
    const f = facts.get(`${r.conversationId}|${r.externalId}`);
    return f === undefined ? [] : [{ row: r, placed: f.placed }];
  });
  return {
    placed: known.filter((k) => k.placed).map((k) => k.row),
    unplaced: known.filter((k) => !k.placed).map((k) => k.row),
  };
}

const markOf = (r: { output: unknown }) =>
  (r.output as { receiver?: { state?: string; collected?: number } } | null)?.receiver;

export async function readCollect(room: RoomRow, w: CollectWindow): Promise<CollectRead> {
  const { placed, unplaced: rows } = await windowRowsOf(room, w);
  const byThread = new Map<string, { thread: string; conversation: string; unplaced: number }>();
  let heldForLive = 0;
  let inReceiver = 0;
  let queued = 0;
  let unplaced = 0;
  for (const r of rows) {
    if (r.deliveredAt === null) {
      heldForLive++;
      continue;
    }
    unplaced++;
    const state = markOf(r)?.state;
    if (state === 'queued') queued++;
    if (state === 'pending' || state === 'receiving') inReceiver++;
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
    placed: placed.length,
    placedByCollect: placed.filter((r) => (markOf(r)?.collected ?? 0) > 0).length,
    unplaced,
    heldForLive,
    queued,
    inReceiver,
    threads: [...byThread.values()],
  };
}

export async function collectWindow(
  room: RoomRow,
  w: CollectWindow,
): Promise<CollectRead & { offered: number }> {
  const rows = (await windowRowsOf(room, w)).unplaced.filter((r) => r.deliveredAt !== null);
  const offered = await db.transaction((tx) =>
    queueCollected(
      tx,
      rows.map((r) => r.id),
    ),
  );
  if (offered > 0) await receiveChannel(room.id);
  return { ...(await readCollect(room, w)), offered };
}

export const COLLECT_TRIES = 5;
export const COLLECT_REST_MS = 60_000;

/**
 * A collected message whose receiver turn never started (no box, or a turn still running) goes back to the
 * queue: the receiver's not-started bound counts from the message's age, so history spends it at once.
 */
export async function resumeCollected(now: Date = new Date()): Promise<string[]> {
  const rested = new Date(now.getTime() - COLLECT_REST_MS).toISOString();
  const tries = sql`COALESCE((m.output->'receiver'->>'collected')::int, 0)`;
  const rows = (await db.execute(sql`
    UPDATE support_actions m SET output = jsonb_set(m.output, '{receiver}', (m.output->'receiver') || jsonb_build_object(
        'state', 'queued', 'attempt', 0, 'at', ${now.toISOString()}::text, 'collected', ${tries} + 1))
     WHERE m.kind = 'message_in' AND m.output->'receiver'->>'state' = 'failed'
       AND ${tries} BETWEEN 1 AND ${COLLECT_TRIES - 1}
       AND (m.output->'receiver'->>'cause' LIKE 'no-device:%' OR m.output->'receiver'->>'cause' LIKE 'in-flight:%')
       AND COALESCE(m.output->'receiver'->>'at', '') < ${rested}
       AND NOT EXISTS (
         SELECT 1 FROM conversation_messages cm JOIN conversation_placements p ON p.message_id = cm.id
          WHERE cm.conversation_id = m.conversation_id AND cm.external_id = m.external_id)
    RETURNING m.id`)) as unknown as Array<{ id: string }>;
  return rows.map((r) => r.id);
}
