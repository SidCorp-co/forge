// Who an ask was put to (ISS-1985 criterion 8), read from the record and never guessed: the name written on the
// ask, the waiting message's author, the member last writing where the ask went, else the room's owner.

import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportConfigOf } from './grants.js';

/**
 * The name the room's owner writes under, read from the record: the owner its grant names, by the key he
 * signed, and the label of his latest message in that room. Null where the room names none or he never wrote.
 * The last place an ask looks for who it was put to: an ask in a room only its owner reads (the operations
 * room) is put to him, and a note core wrote there names no one else.
 */
export async function roomOwnerLabel(roomId: string): Promise<string | null> {
  const [room] = await db.select().from(supportRooms).where(eq(supportRooms.id, roomId)).limit(1);
  if (!room) return null;
  const owner = (await supportConfigOf(room))?.grants?.owner;
  if (!owner) return null;
  const [last] = await db
    .select({ label: supportActions.actorLabel })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        eq(supportActions.actorKey, owner),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  return last?.label?.trim() || null;
}

/**
 * Who an ask was put to: the name recorded on it, else (an ask recorded before it kept one) the waiting
 * message's author, else the room's owner. Read now, never guessed: null where the record holds none.
 */
export async function askedPersonOf(m: {
  to: string | null;
  ofKind?: string | null;
  ofLabel?: string | null;
  roomId: string;
}): Promise<string | null> {
  return (
    m.to?.trim() ||
    (m.ofKind === 'member' ? m.ofLabel?.trim() : null) ||
    (await roomOwnerLabel(m.roomId))
  );
}

/** The label of the member who last wrote in a thread of a chat room, else null. */
export async function lastMemberIn(rid: string, thread: string): Promise<string | null> {
  const [last] = await db
    .select({ label: supportActions.actorLabel })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, rid),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  return last?.label?.trim() || null;
}
