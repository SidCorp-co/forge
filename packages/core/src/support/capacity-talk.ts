// Capacity and configuration talk in a users' room (ISS-1717, owner 2026-12-09): the builder limit, a
// model's quota or token budget are the owner's channel. A room session keeps no other guard (REQ-121
// BC-6), so this one rule is narrow: only these words, only a reply into a room the product's users read.

import { readersOf } from './grants.js';
import { no, type Outcome } from './outcome.js';
import { CAPACITY_PATTERN } from './reply-patterns.js';
import { insertAction, type RoomRow } from './store.js';

/** The first capacity phrase a text holds, or null. */
export function capacityTalkIn(text: string): string | null {
  const found = new RegExp(CAPACITY_PATTERN, 'i').exec(text);
  return found ? found[0].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').trim() : null;
}

/** Null where the post may go; otherwise the refusal, recorded on the thread with nothing posted. */
export async function capacityTalkRefusal(
  room: RoomRow,
  conversationId: string | null,
  thread: string,
  text: string,
  tool: string,
): Promise<Outcome<never> | null> {
  if (tool !== 'reply') return null;
  const quote = capacityTalkIn(text);
  if (!quote) return null;
  if ((await readersOf(room)) !== 'users') return null;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread,
    kind: 'refused',
    actorKind: 'session',
    tool,
    input: { text },
    output: { code: 'SUPPORT_CAPACITY_TALK', quote },
  });
  return no(
    'SUPPORT_REPLY_REFUSED',
    '/text',
    `nothing was posted: the reply says "${quote}", capacity or configuration talk, which belongs to the owner's channel and never a client room. Say what the person gets and when, and leave how the work is provisioned out.`,
  );
}
