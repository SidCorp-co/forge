// A check notice is core's own record, no chat thread: the thread read and the context read a master's
// owed line names answer it from that record, to the project it is owed to (FB-1527).

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { no, type Outcome } from './outcome.js';
import type { Postable } from './post-reach.js';

export interface CheckNotice<T extends Postable = Postable> {
  at: T;
  lines: { by: 'core'; at: string; text: string }[];
}

interface Held {
  note?: unknown;
  ownerNotice?: { projectId?: unknown };
  reminder?: { projectId?: unknown };
}

/** The notice held under `thread` in a room the project reaches; null where the record holds none there. */
export async function checkNoticeRead<T extends Postable>(
  projectId: string,
  rooms: readonly T[],
  rid: string | undefined,
  thread: string,
): Promise<Outcome<CheckNotice<T>> | null> {
  const reached = rooms.filter((r) => !rid || r.room.rid === rid);
  if (reached.length === 0) return null;
  const rows = await db
    .select({
      rid: supportRooms.rid,
      projectId: supportActions.projectId,
      input: supportActions.input,
      placed: sql<unknown>`${supportActions.output}->'voiced'->'projects'`,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        inArray(
          supportRooms.rid,
          reached.map((r) => r.room.rid),
        ),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  if (rows.length === 0) return null;
  const own = rows.filter((r) => {
    const held = (r.input ?? {}) as Held;
    const about = held.ownerNotice?.projectId ?? held.reminder?.projectId;
    const placed = Array.isArray(r.placed) ? r.placed : [];
    if (placed.includes(projectId) || about === projectId) return true;
    return placed.length === 0 && about === undefined && r.projectId === projectId;
  });
  const at = reached.find((r) => r.room.rid === own[0]?.rid);
  if (!at) {
    return no(
      'SUPPORT_THREAD_UNKNOWN',
      '/thread',
      `${thread} is a check notice of another project: only the project it is owed to reads it. Name a thread your own owed list prints. Nothing was read.`,
    );
  }
  return {
    ok: true,
    value: {
      at,
      lines: own.map((r) => ({
        by: 'core' as const,
        at: r.at.toISOString(),
        text: String((r.input as Held | null)?.note ?? ''),
      })),
    },
  };
}
