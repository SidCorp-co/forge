// Who can read where a morning reminder is posted (ISS-1498, ISS-1499, FB-885). The reminder lands
// in the project's thread of the shared operations room, and a person owed a wait who is not a member
// of that room never sees it, whatever it @-mentions (`VISION`'s notify-only-to-act: a wait owed by a
// person reaches them where they read). Core reads the room's members from the chat server and
// marks, in the note the agent reads, who cannot read the thread (or that the list could not be
// read); it brings those waits to their own bell, once a morning, and it never writes or blocks the
// agent's words (prompt-is-a-map): the agent reaches such an owner in a direct message with the
// `direct` of `support.check_result`, which core opens and screens as it does every line it posts.

import { fetchRoomMembers } from '../integrations/rocketchat/index.js';
import { emitNotification } from '../notifications/index.js';
import { plainWords, titleWords } from './room-read-words.js';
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
      title: `${titleWords(project.name, 'project')}: ${held.waits.length} waiting on you`,
      body: asks.join('; '),
      dedupeKey: `wait-reminder-reach:${project.id}:${userId}:${day}`,
      resolutionKey: `wait-reminder-reach:${project.id}:${userId}`,
    });
  }
}
