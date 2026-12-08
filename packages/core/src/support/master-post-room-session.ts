// A master never posts in a room one room session voices (ISS-1678), and the reach a post is placed in
// leaves such rooms out.

import type { SupportMasterPostRequest } from '@forge/contracts/support-channel';
import type { Postable } from './master-post.js';
import { no, type Outcome } from './outcome.js';
import { roomSessionOf } from './room-session-config.js';
import { threadConversation } from './thread-conversation.js';

type Actor = { userId: string; projectId: string };

/**
 * A master never posts in a room one room session voices (ISS-1678, REQ-121 BC-4): the session is the
 * room's only voice and asks the master for facts it needs, so there is no master's report, thread or
 * top-level line to place there. Reach without those rooms, or the refusal naming why nothing may be
 * posted: the room the post names, the room that holds the thread it names, or every room the
 * project binds being such a room.
 */
export async function withoutRoomSessionRooms(
  actor: Actor,
  reach: { rooms: Postable[]; own: Postable[]; followed: Postable[] },
  input: SupportMasterPostRequest,
): Promise<Outcome<typeof reach>> {
  const voiced = new Set<string>();
  for (const at of reach.rooms) if (await roomSessionOf(at.room)) voiced.add(at.room.id);
  if (voiced.size === 0) return { ok: true, value: reach };
  const refuse = (rid: string): Outcome<never> =>
    no(
      'SUPPORT_MASTER_POST_ROOM_SESSION',
      input.rid ? '/rid' : '/thread',
      `${rid} is voiced by its one room session, so a master never posts there, in any thread or at its top level, a report included: the session asks you for the facts it needs directly (\`master_ask\`, listed as owed to you) and says them itself. Hand it the facts with master-tells (\`thread\`, \`facts\`, \`rid\`), and read the room's record to see what it said. Nothing was posted.`,
    );
  const named = reach.rooms.find((r) => voiced.has(r.room.id) && r.room.rid === input.rid);
  if (named) return refuse(named.room.rid);
  if (input.thread && !input.rid) {
    for (const at of reach.rooms) {
      if (voiced.has(at.room.id) && (await threadConversation(at.room.id, input.thread))) {
        return refuse(at.room.rid);
      }
    }
  }
  const keep = (list: Postable[]) => list.filter((r) => !voiced.has(r.room.id));
  const kept = { rooms: keep(reach.rooms), own: keep(reach.own), followed: keep(reach.followed) };
  if (kept.rooms.length === 0) {
    const first = reach.rooms.find((r) => voiced.has(r.room.id));
    return refuse(first?.room.rid ?? actor.projectId);
  }
  return { ok: true, value: kept };
}
