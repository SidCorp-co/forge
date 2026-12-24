// Which conversation a thread of a room is recorded in (ISS-1344, FB-754): the conversation of the
// thread's own venue (`rules.ts:supportVenueId`), read off its first action that carries it. A master
// post the screen refused is recorded with none, and on 2026-11-19 the oldest row of two
// Forge-Communicate threads was such a refusal, so every act in them read the thread as one no
// member wrote in, after the owner had written there.
//
// ISS-2039: the oldest row of a project's thread in the shared operations room is its opening line,
// recorded on the room's top-level conversation (`project-thread.ts:projectThreadFor`), so reading
// the oldest row alone named a conversation none of the thread's messages is in, and the place door
// refused every message of it `TREE_MESSAGE_UNKNOWN` (two live threads, 7 messages, 2026-12-23).

import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversations } from '../db/schema-conversations.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportVenueId } from './rules.js';

/** Whether a conversation's venue is this thread's: the venue, or the venue qualified by a project (`thread.ts:threadConversationOf`). */
function isVenueOfThread(venue: string, rid: string, thread: string): boolean {
  const tail = supportVenueId('', rid, thread);
  return venue.endsWith(tail) || venue.includes(`${tail} `);
}

/** The conversation one thread is recorded in: its own venue's, read off the first action that carries it. */
export async function threadConversation(roomId: string, thread: string): Promise<string | null> {
  const [room] = await db
    .select({ rid: supportRooms.rid })
    .from(supportRooms)
    .where(eq(supportRooms.id, roomId))
    .limit(1);
  if (!room) return null;
  const rows = await db
    .select({ conversationId: supportActions.conversationId, venue: conversations.externalId })
    .from(supportActions)
    .innerJoin(conversations, eq(conversations.id, supportActions.conversationId))
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.thread, thread),
        isNotNull(supportActions.conversationId),
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  return rows.find((r) => isVenueOfThread(r.venue, room.rid, thread))?.conversationId ?? null;
}

/** Whether a member wrote in the thread: a person asked or answered there, so the words are the agent's to say. */
export async function memberWroteIn(roomId: string, thread: string): Promise<boolean> {
  const [row] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
      ),
    )
    .limit(1);
  return Boolean(row);
}
