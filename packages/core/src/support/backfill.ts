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
import { recordCaseEvent } from './case-events.js';
import { handleSupportMessage, UNHANDLED_TOOL } from './inbound.js';
import { recordedInRoom, recordedMessageIdsOn } from './replay-store.js';
import { roomIsBound } from './rooms.js';
import { threadOf } from './rules.js';
import { insertAction, type RoomRow } from './store.js';
import { roomAuth } from './thread.js';
import { ANSWERED_ELSEWHERE } from './thread-answer.js';

export const BACKFILL_WINDOW_MS = 7 * 24 * 60 * 60_000;
/**
 * A replayed message written longer ago than this is not answered as new (ISS-2207 c7): 21 replies went to
 * 5-day-old messages on 12-25. It is kept as its thread's context; those no newer message followed are
 * gathered into one fact for the room's agent, which answers them, if at all, in one post.
 */
export const LATE_AFTER_MS = 24 * 60 * 60_000;
export const LATE_GATHERED_TOOL = 'room_backfill_late';
/** One read of the history asks for this many messages. */
export const BACKFILL_COUNT = 200;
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

const writtenAt = (ts: string | undefined): Date | undefined => {
  const at = ts ? new Date(ts) : undefined;
  return at && !Number.isNaN(at.getTime()) ? at : undefined;
};

type Replayed = { id: string; ts?: string | undefined; tmid?: string | undefined };

async function recordAnsweredHeld(
  room: RoomRow,
  held: readonly Replayed[],
  bots: readonly Replayed[],
): Promise<void> {
  if (held.length === 0 || bots.length === 0) return;
  const known = await recordedInRoom(
    room.id,
    bots.map((b) => b.id),
  );
  const latest = new Map<string, Replayed>();
  for (const b of bots) {
    if (!b.tmid || !b.ts || known.has(b.id)) continue;
    if (b.ts > (latest.get(b.tmid)?.ts ?? '')) latest.set(b.tmid, b);
  }
  const todo = [...latest.entries()].filter(([thread, b]) =>
    held.some((m) => threadOf(m) === thread && (m.ts ?? '') < (b.ts ?? '')),
  );
  if (todo.length === 0) return;
  const done = await recordedInRoom(
    room.id,
    todo.map(([, b]) => `${ANSWERED_BY_BOT_KEY}${b.id}`),
  );
  for (const [thread, b] of todo) {
    if (done.has(`${ANSWERED_BY_BOT_KEY}${b.id}`)) continue;
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: null,
      thread,
      kind: 'routed',
      actorKind: 'core',
      tool: ANSWERED_ELSEWHERE,
      input: { backfill: true, post: b.id },
      externalId: `${ANSWERED_BY_BOT_KEY}${b.id}`,
      createdAt: new Date(b.ts as string),
    });
  }
}

const ANSWERED_BY_BOT_KEY = 'backfill-answered:';

type Late = Replayed & { username?: string | undefined };

/** The fact the room's agent reads for the late messages no newer one followed: never words posted as they are. */
export function lateGatheredNote(late: readonly Late[]): string {
  const lines = late.map(
    (m) =>
      `- thread ${threadOf(m)}, message ${m.id}, by ${m.username ?? 'a member'} at ${m.ts ?? 'an unknown time'}`,
  );
  return [
    `Facts for this room. While Forge was down, ${late.length} message(s) were written here more than a day ago and nobody answered them since:`,
    ...lines,
    'They are past answering one by one, and none of them is a turn of its own. Read their threads; where something is still worth saying, say it in ONE post in this thread that sums them up (who asked what, what is known now, what still needs them), in your own words and the language they write. Never reply in each thread. Where nothing is worth saying, post nothing.',
  ].join('\n');
}

/** One fact for the room's agent, in the newest late message's thread, naming every late message it gathers. */
async function gatherLate(room: RoomRow, late: readonly Late[]): Promise<void> {
  const newest = [...late].sort((a, b) => (b.ts ?? '').localeCompare(a.ts ?? ''))[0];
  if (!newest) return;
  await recordCaseEvent({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: threadOf(newest),
    kind: 'message_in',
    actorKind: 'core',
    tool: LATE_GATHERED_TOOL,
    input: { note: lateGatheredNote(late), tell: 'core', late: late.map((m) => m.id) },
  });
}

export async function backfillRoom(room: RoomRow, now = new Date()): Promise<number | null> {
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
  // a message the bot already answered in its thread is handled history, never owed again: the week is read on every boot
  const botSaid = new Map<string, string>();
  for (const m of read) {
    if (!(m.isBot || m.userId === auth.userId) || !m.ts) continue;
    const thread = m.tmid ?? '';
    if (thread && m.ts > (botSaid.get(thread) ?? '')) botSaid.set(thread, m.ts);
  }
  const answered = (m: { id: string; ts?: string | undefined; tmid?: string | undefined }) =>
    (botSaid.get(m.tmid ?? m.id) ?? '') > (m.ts ?? '');
  const missed = person.filter((m) => !recorded.has(m.id) && !answered(m));
  await recordAnsweredHeld(
    room,
    person.filter((m) => recorded.has(m.id)),
    read.filter((m) => m.isBot || m.userId === auth.userId),
  );
  const routed = (await buildRoutes(room.connectionId)).get(room.rid);
  const route = routed
    ? [routed, ...routed.shared].find((r) => r.bindingId === room.bindingId)
    : undefined;
  const shape = missed.length > 0 ? await resolveRoomShape(auth, room.rid) : null;
  if (missed.length > 0 && (!route || !shape)) {
    await recordFailure(room, since, 'the room is bound to no route this connection serves now');
    return null;
  }
  const lateBefore = new Date(now.getTime() - LATE_AFTER_MS).toISOString();
  const isLate = (m: Replayed) => Boolean(m.ts && m.ts < lateBefore);
  for (const m of missed) {
    if (!route || !shape) break;
    await handleSupportMessage({
      connectionId: room.connectionId,
      ac: { botUserId: auth.userId },
      route,
      m: { ...m, isEdited: false },
      shape,
      ...(writtenAt(m.ts) ? { writtenAt: writtenAt(m.ts) as Date } : {}),
      ...(isLate(m) ? { late: true as const } : {}),
    });
  }
  // a late message a newer one of its thread followed is that one's context; the rest are gathered once
  const followed = (m: Replayed) =>
    person.some((o) => threadOf(o) === threadOf(m) && (o.ts ?? '') > (m.ts ?? ''));
  const lastWords = missed.filter((m) => isLate(m) && !followed(m));
  if (route && shape && lastWords.length > 0) await gatherLate(room, lastWords);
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
