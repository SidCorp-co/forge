// Who can read where a morning reminder is posted (ISS-1498, FB-885). The reminder lands in the
// project's thread of the shared operations room, and a person owed a wait who is not a member of
// that room never sees it, whatever it @-mentions (`VISION`'s notify-only-to-act: a wait owed by a
// person reaches them where they can read it). Core reads the room's members from the chat server,
// teaches the agent who cannot read the thread, brings those waits to their own bell, and refuses a
// post that @-mentions one of them, naming who and what to do (`mention-reach.ts` is the same read).

import { fetchRoomMembers } from '../integrations/rocketchat/index.js';
import { emitNotification } from '../notifications/index.js';
import { mentionsIn } from './channel.js';
import { no, type Outcome } from './outcome.js';
import { plainWords } from './room-read-words.js';
import type { RoomRow } from './store.js';
import { roomAuth } from './thread.js';
import type { Wait } from './wait-reminder-waits.js';

/** The usernames (lower case) the chat server lists in `room`; null where it lists none (read as unknown). */
export async function roomReaders(room: RoomRow): Promise<Set<string> | null> {
  const { auth } = await roomAuth(room);
  const members = await fetchRoomMembers(auth, room.rid);
  if (!members) return null;
  return new Set(members.flatMap((m) => [m.username.toLowerCase(), m.userId.toLowerCase()]));
}

/** Whether an owner reads the room: false only where the room's members are known and omit them. */
export const readsRoom = (readers: Set<string> | null, mention: string | null): boolean =>
  readers === null || (mention !== null && readers.has(mention.toLowerCase()));

/** `waits` with each owner marked by whether they read the room (`inThread`); unknown leaves it unset. */
export function withReach(waits: readonly Wait[], readers: Set<string> | null): Wait[] {
  if (readers === null) return [...waits];
  return waits.map((w) => ({
    ...w,
    owes: w.owes.map((o) => ({ ...o, inThread: readsRoom(readers, o.mention) })),
  }));
}

/** The owners of `waits` who cannot read the room, once each, with the waits they owe. */
export function unreadOwers(waits: readonly Wait[]): Map<string, { name: string; waits: Wait[] }> {
  const out = new Map<string, { name: string; waits: Wait[] }>();
  for (const w of waits) {
    for (const o of w.owes) {
      if (o.inThread !== false) continue;
      const held = out.get(o.userId) ?? { name: o.name, waits: [] };
      held.waits.push(w);
      out.set(o.userId, held);
    }
  }
  return out;
}

/**
 * The waits each owner who cannot read the thread owes, brought to that owner's own bell, once a
 * morning: a decision a person owes reaches them where they read, as one notice to act on.
 */
export async function tellOutsiders(
  project: { id: string; name: string },
  day: string,
  waits: readonly Wait[],
): Promise<void> {
  for (const [userId, held] of unreadOwers(waits)) {
    const asks = held.waits.map((w) => `${plainWords(w.ask, 'a decision')} (${w.link})`);
    await emitNotification({
      userId,
      projectId: project.id,
      type: 'ops_alert',
      severity: 'warning',
      title: `${project.name}: ${held.waits.length} waiting on you`,
      body: asks.join('; '),
      dedupeKey: `wait-reminder-reach:${project.id}:${userId}:${day}`,
      resolutionKey: `wait-reminder-reach:${project.id}:${userId}`,
    });
  }
}

/**
 * Refused by name where a post to the thread @-mentions an owner who cannot read it: the mention
 * reaches nobody. Null where every mentioned owner reads the room, or the room's members are unknown.
 */
export async function unreadMention<T>(
  room: RoomRow,
  waits: readonly Wait[],
  text: string,
): Promise<Outcome<T> | null> {
  const named = new Set(mentionsIn(text).map((m) => m.toLowerCase()));
  if (named.size === 0) return null;
  const readers = await roomReaders(room);
  if (readers === null) return null;
  const outsiders = new Map<string, string>();
  for (const w of waits) {
    for (const o of w.owes) {
      if (o.mention && named.has(o.mention.toLowerCase()) && !readsRoom(readers, o.mention)) {
        outsiders.set(o.mention, o.name);
      }
    }
  }
  if (outsiders.size === 0) return null;
  const who = [...outsiders.keys()].map((m) => `@${m}`).join(', ');
  return no<T>(
    'SUPPORT_REMINDER_MENTION_UNREAD',
    '/finding',
    `${who} is not a member of the room this reminder is posted in, so the mention reaches nobody and the post is never read by them; nothing was posted. Name them plainly without the @ (their name, the wait, its link), for the team to carry; their own bell already holds the wait. Post again`,
  );
}
