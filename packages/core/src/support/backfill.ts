// What a bound room's group said while core was down (ISS-2231): the live inbound path takes a message
// when the chat server pushes it, so one written while core was stopped never arrived, and nothing read
// it later: a person's instruction was lost silently. On boot, each bound room reads its group's history
// since the last message Forge saw there and stores what is missing through the same inbound path
// (`inbound.ts:handleSupportMessage`, idempotent on the external message id), so placement runs as for a
// live one. A room it cannot read is recorded as a refused `message_unhandled` row with the code
// `ROOM_BACKFILL_UNREADABLE` (the row the project's master is already told of) and read again on the next
// sweep; a backfill that finds nothing records that it read and found nothing. Core words nothing to a person.

import { desc, eq, and } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import {
  buildRoutes,
  decideSkip,
  fetchRoomMessagesSince,
  resolveRoomShape,
} from '../integrations/rocketchat/index.js';
import { logger } from '../lib/logger.js';
import { handleSupportMessage, UNHANDLED_TOOL } from './inbound.js';
import { recordedMessageIdsOn } from './replay-store.js';
import { roomIsBound } from './rooms.js';
import { insertAction, type RoomRow } from './store.js';
import { roomAuth } from './thread.js';

/** How far back a room with no recorded message reads, and the furthest any backfill reaches: a week. */
export const BACKFILL_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** At most this many messages of one room are read in one backfill; reaching it is recorded as `truncated`. */
export const BACKFILL_COUNT = 200;

export const BACKFILL_TOOL = 'room_backfill';
export const BACKFILL_UNREADABLE = 'ROOM_BACKFILL_UNREADABLE';
const BACKFILL_THREAD = 'room_backfill';

/** Rooms read this process: a boot reads each once; a room not read yet (or unreadable) is tried again. */
const done = new Set<string>();
/** Rooms whose last try failed, so a failing room records its failure once and not at every sweep. */
const failing = new Set<string>();

/** Forget what this process backfilled (a test boots core again). */
export function resetBackfillForTest(): void {
  done.clear();
  failing.clear();
}

/**
 * The newest message Forge saw in group `rid`, in any project's room: the chat server's own timestamp
 * where the record holds it (a message recorded late carries its real time), else when it was recorded.
 */
export async function lastSeenOn(rid: string): Promise<Date | null> {
  const rows = await db
    .select({ at: supportActions.createdAt, input: supportActions.input })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, rid),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(200);
  let newest: Date | null = null;
  for (const r of rows) {
    const said = (r.input as { ts?: unknown } | null)?.ts;
    const parsed = typeof said === 'string' ? new Date(said) : null;
    const at = parsed && !Number.isNaN(parsed.getTime()) ? parsed : r.at;
    if (!newest || at > newest) newest = at;
  }
  return newest;
}

async function recordFailure(room: RoomRow, since: Date, detail: string): Promise<void> {
  logger.error(
    { roomId: room.id, rid: room.rid, since: since.toISOString() },
    'support: a bound room could not be read for its backfill; tried again at the next sweep',
  );
  if (failing.has(room.id)) return;
  failing.add(room.id);
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: BACKFILL_THREAD,
    kind: 'refused',
    actorKind: 'core',
    tool: UNHANDLED_TOOL,
    input: { backfill: true, since: since.toISOString() },
    output: { code: BACKFILL_UNREADABLE, detail },
  });
}

/**
 * Read one bound room's group since its last seen message and take what is missing. The count taken
 * comes back; null where the room could not be read (recorded, tried again).
 */
export async function backfillRoom(room: RoomRow, now = new Date()): Promise<number | null> {
  const floor = new Date(now.getTime() - BACKFILL_WINDOW_MS);
  const last = await lastSeenOn(room.rid);
  const since = last && last > floor ? last : floor;
  let read: Awaited<ReturnType<typeof fetchRoomMessagesSince>>;
  let auth: Awaited<ReturnType<typeof roomAuth>>['auth'];
  try {
    auth = (await roomAuth(room)).auth;
    read = await fetchRoomMessagesSince(auth, room.rid, {
      count: BACKFILL_COUNT,
      oldest: since.toISOString(),
    });
  } catch (err) {
    await recordFailure(room, since, err instanceof Error ? err.message : String(err));
    return null;
  }
  if (!read) {
    await recordFailure(room, since, 'the chat server returned no history for the group');
    return null;
  }
  failing.delete(room.id);
  const person = read.filter(
    (m) =>
      !m.isBot && !(m.ts && new Date(m.ts) <= since) && decideSkip(m, auth.userId) === null,
  );
  const recorded = await recordedMessageIdsOn(
    room.rid,
    person.map((m) => m.id),
  );
  const missed = person.filter((m) => !recorded.has(m.id));
  const routed = (await buildRoutes(room.connectionId)).get(room.rid);
  const route = routed
    ? [routed, ...routed.shared].find((r) => r.bindingId === room.bindingId)
    : undefined;
  const shape = missed.length > 0 ? await resolveRoomShape(auth, room.rid) : null;
  if (missed.length > 0 && (!route || !shape)) {
    await recordFailure(room, since, 'the room is bound to no route this connection serves now');
    return null;
  }
  for (const m of missed) {
    if (!route || !shape) break;
    await handleSupportMessage({
      connectionId: room.connectionId,
      ac: { botUserId: auth.userId },
      route,
      m: { ...m, isEdited: false },
      shape,
    });
  }
  // what the backfill did, said even where it found nothing
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: BACKFILL_THREAD,
    kind: 'operation',
    actorKind: 'core',
    tool: BACKFILL_TOOL,
    input: {
      since: since.toISOString(),
      read: read.length,
      missed: missed.length,
      ...(read.length >= BACKFILL_COUNT ? { truncated: true } : {}),
    },
  });
  logger.info(
    { roomId: room.id, rid: room.rid, read: read.length, missed: missed.length },
    missed.length > 0
      ? 'support: a bound room took the messages written while core was down'
      : 'support: a bound room was read for its backfill and held every message',
  );
  return missed.length;
}

/** Every bound room not yet read this process reads its group's history (boot, then each sweep for a room that failed). */
export async function backfillBoundRooms(): Promise<void> {
  const rooms = await db.select().from(supportRooms).orderBy(supportRooms.createdAt);
  for (const room of rooms) {
    if (done.has(room.id)) continue;
    if (!(await roomIsBound(room))) continue;
    const taken = await backfillRoom(room).catch((err: unknown) => {
      logger.error({ err, roomId: room.id }, 'support: backfilling a bound room failed');
      return null;
    });
    if (taken !== null) done.add(room.id);
  }
}
