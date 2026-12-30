// Where a master's read of a thread starts and what it left out (ISS-2288 c138): the threads holding records
// before a time, and when a named message of a thread was first recorded.

import { and, eq, inArray, lt, min } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { type RoomRow, roomsOnRid } from './store.js';

export async function threadsWithRecordsBefore(
  rooms: readonly RoomRow[],
  threads: readonly string[],
  at: Date,
): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ thread: supportActions.thread })
    .from(supportActions)
    .where(
      and(
        inArray(
          supportActions.roomId,
          rooms.map((r) => r.id),
        ),
        inArray(supportActions.thread, [...threads]),
        inArray(supportActions.kind, ['message_in', 'reply', 'routed', 'announced']),
        lt(supportActions.createdAt, at),
      ),
    );
  return new Set(rows.flatMap((r) => (r.thread ? [r.thread] : [])));
}

/** When a message of the thread was first recorded, on any binding's record of the group. */
export async function messageAt(
  room: RoomRow,
  thread: string,
  message: string,
): Promise<Date | null> {
  const holders = await roomsOnRid(room.rid);
  const [row] = await db
    .select({ at: min(supportActions.createdAt) })
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, [room.id, ...holders.map((r) => r.id)]),
        eq(supportActions.thread, thread),
        eq(supportActions.externalId, message),
      ),
    );
  return row?.at ?? null;
}
