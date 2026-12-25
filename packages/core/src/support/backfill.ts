// Reads each bound room's group history missed while core was down (ISS-2231) and stores it through the inbound path.

import { db } from '../db/client.js';
import { supportRooms } from '../db/schema-support.js';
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

export const BACKFILL_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** One read of the history asks for this many messages. */
export const BACKFILL_COUNT = 200;
/** At most this many reads (newest page first) of one room in one backfill; reaching it is recorded as `truncated`. */
export const BACKFILL_PAGES = 10;

export const BACKFILL_TOOL = 'room_backfill';
export const BACKFILL_UNREADABLE = 'ROOM_BACKFILL_UNREADABLE';
const BACKFILL_THREAD = 'room_backfill';

const done = new Set<string>();
const failing = new Set<string>();

export function resetBackfillForTest(): void {
  done.clear();
  failing.clear();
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

export async function backfillRoom(room: RoomRow, now = new Date()): Promise<number | null> {
  // From the start of the window, never from the newest message held: a message that arrived live after the
  // gap (or before this read ran) would put that newest message past the lost one, and the gap would never be
  // looked at (ISS-2231 criterion 3). The store is idempotent on the message id, so a wider read adds nothing twice.
  const since = new Date(now.getTime() - BACKFILL_WINDOW_MS);
  let read: NonNullable<Awaited<ReturnType<typeof fetchRoomMessagesSince>>> | null = [];
  let truncated = false;
  let auth: Awaited<ReturnType<typeof roomAuth>>['auth'];
  try {
    auth = (await roomAuth(room)).auth;
    let latest: string | undefined;
    for (let page = 0; page < BACKFILL_PAGES; page += 1) {
      const got = await fetchRoomMessagesSince(auth, room.rid, {
        count: BACKFILL_COUNT,
        oldest: since.toISOString(),
        ...(latest ? { latest } : {}),
      });
      if (!got) {
        read = null;
        break;
      }
      read.push(...got);
      const oldestOfPage = got[0]?.ts;
      if (got.length < BACKFILL_COUNT || !oldestOfPage || oldestOfPage === latest) break;
      latest = oldestOfPage;
      if (page === BACKFILL_PAGES - 1) truncated = true;
    }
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
    (m) => !m.isBot && !(m.ts && new Date(m.ts) <= since) && decideSkip(m, auth.userId) === null,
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
      ...(truncated ? { truncated: true } : {}),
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
