// Who a morning reminder's thread reaches (ISS-1498, ISS-1499, FB-885, FB-1544): an owner is outside
// it only where Forge knows their chat account and the room's members omit it, and one with no chat
// name known is listed as that. The note, the owners' bell and the `direct` of `support.check_result`
// all read it through `unreachedOf`, so they cannot disagree; core never writes the agent's words.

import { fetchRoomMembers } from '../integrations/rocketchat/index.js';
import { webBaseUrl } from '../lib/web-base-url.js';
import { emitNotification } from '../notifications/index.js';
import { plainWords, titleWords } from './room-read-words.js';
import type { RoomRow } from './store.js';
import { roomAuth } from './thread.js';
import type { Ower, Wait } from './wait-reminder-waits.js';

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

/** Whether Forge knows a chat account for an owner: their own confirmed link or an admin's standing naming. */
export const chatNameKnown = (o: Ower): boolean =>
  o.mention !== null || (o.chatIds?.length ?? 0) > 0;

/** What a direct message to an owner is addressed by: their chat name, else their chat account's id. */
export const handleOf = (o: Ower): string | null => o.mention ?? o.chatIds?.[0] ?? null;

/** `waits` with each owner Forge knows a chat account for marked `inThread`; unknown leaves it unset. */
export function withReach(waits: readonly Wait[], readers: Set<string> | null): Wait[] {
  if (readers === null) return [...waits];
  return waits.map((w) => ({
    ...w,
    owes: w.owes.map((o) =>
      chatNameKnown(o)
        ? {
            ...o,
            inThread: [o.mention, ...(o.chatIds ?? [])].some((k) => k && readsRoom(readers, k)),
          }
        : o,
    ),
  }));
}

/** An owner the reminder lists apart, once each, with the waits they owe. */
export interface Unreached {
  ower: Ower;
  handle: string | null;
  waits: Wait[];
}

/** Who the thread does not reach: `outside`, a known chat account the room omits; `unnamed`, no chat
 * name known. Its note, its owners' bell and the `direct` it takes all read this one reading. */
export function unreachedOf(waits: readonly Wait[]): {
  outside: Map<string, Unreached>;
  unnamed: Map<string, Unreached>;
} {
  const outside = new Map<string, Unreached>();
  const unnamed = new Map<string, Unreached>();
  for (const w of waits) {
    for (const o of w.owes) {
      const into = !chatNameKnown(o) ? unnamed : o.inThread === false ? outside : null;
      if (!into) continue;
      const held = into.get(o.userId) ?? {
        ower: o,
        handle: handleOf(o),
        waits: [],
      };
      held.waits.push(w);
      into.set(o.userId, held);
    }
  }
  return { outside, unnamed };
}

/** The way an owner with no chat name known is reached: their own Forge bell and the project's Needs you. */
export const unnamedWayOf = (slug: string): string =>
  `their Forge bell, where core brings this morning's waits to them, and the Needs you on the project's page ${webBaseUrl() ?? ''}/projects/${slug}; a chat name becomes known once they link their chat account or an admin names it`;

export function addresseeOf(
  waits: readonly Wait[],
  to: string,
): { kind: 'outside' | 'unnamed'; at: Unreached } | null {
  const key = to.replace(/^@/, '').toLowerCase();
  const { outside, unnamed } = unreachedOf(waits);
  for (const at of outside.values()) {
    const keys = [at.ower.mention, ...(at.ower.chatIds ?? [])];
    if (keys.some((k) => k?.toLowerCase() === key)) return { kind: 'outside', at };
  }
  for (const at of unnamed.values()) {
    if ([at.ower.name, at.ower.userId].some((k) => k.toLowerCase() === key)) {
      return { kind: 'unnamed', at };
    }
  }
  return null;
}

/** Each owner the thread does not reach gets the waits they owe on their own bell, once a morning. */
export async function tellOutsiders(
  project: { id: string; name: string },
  day: string,
  waits: readonly Wait[],
): Promise<void> {
  const { outside, unnamed } = unreachedOf(waits);
  for (const [userId, held] of [...outside, ...unnamed]) {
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
