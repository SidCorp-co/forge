// A thread of an operations room, read from the room's own record (ISS-1726): the shared room's
// conversation of a thread can hold only the heads a session wrote, so `support.thread` served an
// operations room's thread as top-level heads and the keeper's ask for a stale message was blind. The
// room's `message_in` and `reply` actions hold every member message and every reply of the thread with
// the chat server's id, so a thread is read from them, oldest first.

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import type { RoomRow } from './store.js';

export interface ThreadLine {
  id: string | null;
  role: string;
  from: string | null;
  text: string;
  at: string;
}

/** The last `limit` lines of `thread` as the room recorded them, or [] where it recorded none. */
export async function operationsThreadLines(
  room: RoomRow,
  thread: string,
  limit: number,
): Promise<ThreadLine[]> {
  const rows = await db
    .select({
      id: supportActions.externalId,
      kind: supportActions.kind,
      label: supportActions.actorLabel,
      key: supportActions.actorKey,
      text: sql<string>`coalesce(${supportActions.input}->>'text', '')`,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.thread, thread),
        inArray(supportActions.kind, ['message_in', 'reply']),
        sql`NOT (COALESCE(${supportActions.output}, '{}'::jsonb) ? 'dropped')`,
        // a note core wrote for the session (the keeper's ask) carries no `text`: it is no line of the thread
        sql`NOT (${supportActions.actorKind} = 'core' AND COALESCE(${supportActions.input}->>'text', '') = '')`,
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(limit);
  return rows.reverse().map((r) => ({
    id: r.id,
    role: r.kind === 'message_in' ? 'user' : 'assistant',
    from: r.kind === 'message_in' ? (r.label ?? r.key ?? null) : null,
    text: r.text,
    at: r.at.toISOString(),
  }));
}
