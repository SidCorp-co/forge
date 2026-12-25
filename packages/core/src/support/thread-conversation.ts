// A thread is recorded in its venue's conversation, read off its first action that carries it (ISS-1344, ISS-2039).

import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { conversations } from '../db/schema-conversations.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportVenueId } from './rules.js';

function isVenueOfThread(venue: string, rid: string, thread: string): boolean {
  const tail = supportVenueId('', rid, thread);
  return venue.endsWith(tail) || venue.includes(`${tail} `);
}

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
