// Which room a thread's first message is in, by the chat server's word (split from master-post.ts).

import { fetchMessage } from '../integrations/rocketchat/index.js';
import type { Postable } from './master-post.js';
import { roomAuth } from './thread.js';

/** The chat server's word on a thread: the room its first message is in, a reply's own thread, or nothing. */
export type Root =
  | { kind: 'root'; rid: string }
  | { kind: 'reply'; tmid: string }
  | { kind: 'unknown' };

/** Ask the chat server, through each named room's bot, which room the thread's first message is in. */
export async function rootOf(rooms: readonly Postable[], thread: string): Promise<Root> {
  const asked = new Set<string>();
  for (const { room } of rooms) {
    if (asked.has(room.connectionId)) continue;
    asked.add(room.connectionId);
    const { auth } = await roomAuth(room);
    const message = await fetchMessage(auth, thread);
    if (!message?.rid) continue;
    if (message.tmid) return { kind: 'reply', tmid: message.tmid };
    return { kind: 'root', rid: message.rid };
  }
  return { kind: 'unknown' };
}
