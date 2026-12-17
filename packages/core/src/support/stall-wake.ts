// Work that stands still is handed to the project's room agent by a timed wake, with no turn open and
// no person asking (ISS-1517, ISS-1516 criterion 3). `stall.ts` reads what stands still (its one
// reading, shared with the note a turn is handed beside a member's message); here that reading is
// written as a task into a thread no member wrote in, once per standing stall and again each further
// `SUPPORT_STALL_MINUTES` it stands, and the agent's session is woken with it. The note teaches the
// order, never core: act first with what each line names, read the live work again, and only then
// say anything, and say it in no users' room unless a person there is waiting on it.

import { createHash } from 'node:crypto';
import { SUPPORT_STALL_MINUTES } from '@forge/contracts/support-system';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { findProjectSlugs } from '../projects/index.js';
import { deliverWaiting } from './dispatch.js';
import { supportConfigOf } from './grants.js';
import { NEVER_NAME_THE_HAND } from './room-voice.js';
import { type Stall, stallsOf } from './stall.js';
import { insertAction, type RoomRow, roomsHoldingSessions } from './store.js';
import { roomAuth, threadConversationOf } from './thread.js';

export const STALL_THREAD_PREFIX = 'stall-';

/** The agent room a project's stalls are handed in: its owner's room, else its first. */
async function agentRoomOf(rooms: RoomRow[]): Promise<RoomRow | null> {
  for (const room of rooms) {
    const ownerRoom = (await supportConfigOf(room))?.ownerRoom;
    if (ownerRoom === room.rid) return room;
  }
  return rooms[0] ?? null;
}

/** How many stalls one wake lists: the longest standing first, the rest on a later sweep. */
const PER_WAKE = 8;

/** Which round of its standing a stall is in: a new round is a new wake, so one that stays is raised again. */
const roundOf = (s: Stall) => Math.floor(s.minutes / SUPPORT_STALL_MINUTES);

/** The thread one set of stalls is handed in: the same for the same stalls in the same round. */
export function stallThreadOf(projectId: string, stalls: readonly Stall[]): string {
  const key = stalls
    .map((s) => `${s.kind}:${s.since}:${roundOf(s)}`)
    .sort()
    .join('|');
  return `${STALL_THREAD_PREFIX}${createHash('sha256').update(`${projectId}|${key}`).digest('hex').slice(0, 24)}`;
}

/** What the agent reads: that no person asked, what to do first, then each stall as the record reads it. */
export function stallWakeNote(thread: string, slug: string, stalls: readonly Stall[]): string {
  const lines = stalls.map((s, i) => `${i + 1}. ${s.what}, ${s.minutes} minutes: ${s.first}`);
  return [
    `Work on ${slug} has made no progress for ${SUPPORT_STALL_MINUTES} minutes or more, and no one asked you about it.`,
    lines.join('\n'),
    `Act first, in this thread (${thread}): make the act each line names, then read support.system again to see what it changed. Take an act only where the work still stands still after that read; one refused by name is read as what to do instead, never made again.`,
    `While the work moves again, do not narrate each act to anyone. Where what stands still is something only a person can settle, put it to the project's decider with support.ask_owner as a short choice with your recommendation, in plain words; where a person in a room is waiting on it and has not been told it stands still, tell that thread once, now, what blocks it and the next step with when, in your own voice, and once more when it is done with the outcome; a thread already told the same block hears nothing new; ${NEVER_NAME_THE_HAND}.`,
  ].join('\n');
}

/** Hand the agent of `room`'s project what stands still that it was not handed in this round. */
export async function handStalls(room: RoomRow, now: Date = new Date()): Promise<boolean> {
  const stalls = (await stallsOf(room.projectId, now)).slice(0, PER_WAKE);
  if (stalls.length === 0) return false;
  const thread = stallThreadOf(room.projectId, stalls);
  // unique per room and message id: the same round of the same stalls is handed once
  const [seen] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.externalId, thread),
      ),
    )
    .limit(1);
  if (seen) return false;
  const slug = (await findProjectSlugs([room.projectId])).get(room.projectId) ?? room.projectId;
  const { namespace } = await roomAuth(room);
  const conversation = await threadConversationOf(room, namespace, thread);
  const row = await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: conversation.id,
    thread,
    kind: 'message_in',
    actorKind: 'core',
    input: {
      note: stallWakeNote(thread, slug, stalls),
      stalls: stalls.map((s) => ({ kind: s.kind, since: s.since })),
    },
    externalId: thread,
  });
  if (!row) return false;
  await deliverWaiting(room.id);
  return true;
}

/**
 * The room whose agent is woken: the project's own agent room (its owner's first), else an operations
 * room, else a support room, where the note's own rule holds: no running commentary on the work, a
 * person waiting on it hears once what blocks it and the next step, and what only a person can settle
 * goes to the decider.
 */
async function wakeRoomOf(rooms: RoomRow[]): Promise<RoomRow | null> {
  const agent = rooms.filter((r) => r.kind === 'agent');
  if (agent.length > 0) return agentRoomOf(agent);
  return rooms.find((r) => r.kind === 'operations') ?? rooms[0] ?? null;
}

/** A process timer: every project's agent is woken with the work that stands still on its project. */
export async function wakeOnStalls(now: Date = new Date()): Promise<number> {
  const byProject = new Map<string, RoomRow[]>();
  for (const room of await roomsHoldingSessions()) {
    byProject.set(room.projectId, [...(byProject.get(room.projectId) ?? []), room]);
  }
  let woken = 0;
  for (const rooms of byProject.values()) {
    const room = await wakeRoomOf(rooms);
    if (!room) continue;
    try {
      if (await handStalls(room, now)) woken += 1;
    } catch (err) {
      logger.error({ err, roomId: room.id }, 'support: work that stands still was not handed on');
    }
  }
  return woken;
}
