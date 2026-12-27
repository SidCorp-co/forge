// Reads a bound room's group history that the live stream did not hand over (ISS-2231, ISS-2327) and stores it through the inbound path.

import {
  buildRoutes,
  decideSkip,
  fetchRoomMessagesSince,
  type HistoryFailure,
  isHistoryFailure,
  type RocketChatIncomingMessage,
  resolveRoomShape,
} from '../integrations/rocketchat/index.js';
import { logger } from '../lib/logger.js';
import { type CheckFailure, failedHere, refusedByChat } from './backfill-failure.js';
import { recordCaseEvent } from './case-events.js';
import { handleSupportMessage, UNHANDLED_TOOL } from './inbound.js';
import {
  recordedInRoom,
  recordedMessageIdsOn,
  recordedPostsOn,
  recordedResultsOn,
} from './replay-store.js';
import { noteReadRoom, noteUnreadRoom } from './room-unread.js';
import { threadOf } from './rules.js';
import { insertAction, type RoomRow } from './store.js';
import { roomAuth } from './thread.js';
import { ANSWERED_ELSEWHERE } from './thread-answer.js';

export const BACKFILL_WINDOW_MS = 7 * 24 * 60 * 60_000;
// past this a replayed message is context, never a turn: 21 replies went to 5-day-old messages on 12-25 (ISS-2207 c7)
export const LATE_AFTER_MS = 24 * 60 * 60_000;
export const LATE_GATHERED_TOOL = 'room_backfill_late';
export const BACKFILL_COUNT = 200;
export const BACKFILL_PAGES = 10;
// the stream queues a room's frames, so a message this young may still be on its way: never context
export const LIVE_PATH_LAG_MS = 2 * 60_000;

export const BACKFILL_TOOL = 'room_backfill';
export const BACKFILL_UNREADABLE = 'ROOM_BACKFILL_UNREADABLE';
const BACKFILL_THREAD = 'room_backfill';
// a room still failing is recorded again inside the day the brief reads back
const RECORD_AGAIN_MS = 12 * 60 * 60_000;

const failing = new Map<string, { answered: string; at: number }>();

export function resetBackfillForTest(): void {
  failing.clear();
}

async function recordFailure(room: RoomRow, since: Date, why: CheckFailure): Promise<void> {
  logger.error(
    { roomId: room.id, rid: room.rid, since: since.toISOString() },
    'support: a bound room could not be read for its backfill; tried again at the next sweep',
  );
  const last = failing.get(room.id);
  if (last?.answered === why.answered && Date.now() - last.at < RECORD_AGAIN_MS) return;
  failing.set(room.id, { answered: why.answered, at: Date.now() });
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: BACKFILL_THREAD,
    kind: 'refused',
    actorKind: 'core',
    tool: UNHANDLED_TOOL,
    input: { backfill: true, since: since.toISOString() },
    output: { code: BACKFILL_UNREADABLE, detail: `${why.answered}; ${why.putRight}`, ...why },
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
  const latest = new Map<string, Replayed>();
  for (const b of bots) {
    if (!b.tmid || !b.ts) continue;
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

export function lateGatheredNote(late: readonly Late[]): string {
  const lines = late.map(
    (m) =>
      `- thread ${threadOf(m)}, message ${m.id}, by ${m.username ?? 'a member'} at ${m.ts ?? 'an unknown time'}`,
  );
  return [
    `Facts for this room. While Forge was down, ${late.length} message(s) were written here more than a day ago, and no bot post or recorded answer followed them in their thread:`,
    ...lines,
    'They are past answering one by one, and none of them is a turn of its own. Before you say anything of one, read the posts of its thread and what is recorded for it (the context door): a result may stand in another thread or under another project. Where a result stands, post nothing for it, and never tell a person their request is stuck or unchanged without having read that record. Then, where something is still worth saying, say it in ONE post in this thread that sums them up (who asked what, what is known now, what still needs them), in your own words and the language they write. Never reply in each thread. Where nothing is worth saying, post nothing.',
  ].join('\n');
}

async function gatherLateIntoOneNote(room: RoomRow, late: readonly Late[]): Promise<void> {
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

export interface BackfillOptions {
  since?: Date;
  quiet?: boolean;
}

export async function backfillRoom(
  room: RoomRow,
  now = new Date(),
  opts: BackfillOptions = {},
): Promise<number | null> {
  const floor = new Date(now.getTime() - BACKFILL_WINDOW_MS);
  const since = opts.since && opts.since > floor ? opts.since : floor;
  const read: RocketChatIncomingMessage[] = [];
  let failure: HistoryFailure | null = null;
  let thrown: string | null = null;
  let truncated = false;
  let auth: Awaited<ReturnType<typeof roomAuth>>['auth'] | undefined;
  try {
    auth = (await roomAuth(room)).auth;
    let latest: string | undefined;
    for (let page = 0; page < BACKFILL_PAGES; page += 1) {
      const got = await fetchRoomMessagesSince(auth, room.rid, {
        count: BACKFILL_COUNT,
        oldest: since.toISOString(),
        ...(latest ? { latest } : {}),
      });
      if (isHistoryFailure(got)) {
        failure = got;
        break;
      }
      read.push(...got);
      const oldestOfPage = got[0]?.ts;
      if (got.length < BACKFILL_COUNT || !oldestOfPage || oldestOfPage === latest) break;
      latest = oldestOfPage;
      if (page === BACKFILL_PAGES - 1) truncated = true;
    }
  } catch (err) {
    failure = { failed: true, kind: 'credential', refusals: [] };
    thrown = err instanceof Error ? err.message : String(err);
  }
  if (failure || !auth) {
    failure ??= { failed: true, kind: 'credential', refusals: [] };
    const why = thrown ? failedHere(thrown) : refusedByChat(failure.refusals);
    await recordFailure(room, since, why);
    await noteUnreadRoom(room, failure, why);
    return null;
  }
  const wasFailing = failing.delete(room.id);
  noteReadRoom(room);
  const person = read.filter(
    (m) => !m.isBot && !(m.ts && new Date(m.ts) <= since) && decideSkip(m, auth.userId) === null,
  );
  const recorded = await recordedMessageIdsOn(
    room.rid,
    person.map((m) => m.id),
  );
  const bots = read.filter((m) => m.isBot || m.userId === auth.userId);
  // a post Forge recorded was made for what Forge held, never for a message it had not recorded
  const ours = await recordedPostsOn(
    room.rid,
    bots.map((b) => b.id),
  );
  const unrecorded = bots.filter((b) => !ours.has(b.id));
  const botSaid = new Map<string, string>();
  for (const m of unrecorded) {
    if (!m.ts) continue;
    const thread = m.tmid ?? '';
    if (thread && m.ts > (botSaid.get(thread) ?? '')) botSaid.set(thread, m.ts);
  }
  // a late message is never a turn: a result on its thread's record keeps it out of the note (FB-1611)
  const results = await recordedResultsOn(room.rid, [...new Set(person.map(threadOf))]);
  const lateBefore = new Date(now.getTime() - LATE_AFTER_MS).toISOString();
  const isLate = (m: Replayed) => Boolean(m.ts && m.ts < lateBefore);
  const liveAfter = new Date(now.getTime() - LIVE_PATH_LAG_MS).toISOString();
  const answered = (m: Replayed) =>
    !(m.ts && m.ts > liveAfter) &&
    ((botSaid.get(m.tmid ?? m.id) ?? '') > (m.ts ?? '') ||
      (isLate(m) && (results.get(threadOf(m))?.toISOString() ?? '') > (m.ts ?? '~')));
  const missed = person.filter((m) => !recorded.has(m.id));
  const routed = (await buildRoutes(room.connectionId)).get(room.rid);
  const route = routed
    ? [routed, ...routed.shared].find((r) => r.bindingId === room.bindingId)
    : undefined;
  const shape = missed.length > 0 ? await resolveRoomShape(auth, room.rid) : null;
  if (missed.length > 0 && (!route || !shape)) {
    await recordFailure(room, since, failedHere('no route of this connection serves the room now'));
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
      ...(writtenAt(m.ts) ? { writtenAt: writtenAt(m.ts) as Date } : {}),
      ...(isLate(m) || answered(m) ? { context: true as const } : {}),
    });
  }
  await recordAnsweredHeld(
    room,
    person.filter((m) => recorded.has(m.id) || (route && shape && answered(m))),
    unrecorded,
  );
  // a late message a newer one of its thread followed is that one's context; the rest are gathered once
  const followed = (m: Replayed) =>
    person.some((o) => threadOf(o) === threadOf(m) && (o.ts ?? '') > (m.ts ?? ''));
  const lastWords = missed.filter((m) => isLate(m) && !answered(m) && !followed(m));
  if (route && shape && lastWords.length > 0) await gatherLateIntoOneNote(room, lastWords);
  if (opts.quiet && missed.length === 0 && !wasFailing) return 0;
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
      answered: missed.filter(answered).length,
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
