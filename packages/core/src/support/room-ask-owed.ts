// A room session's direct questions to a project's master (ISS-1678, REQ-121 BC-3). A question is one
// `master_ask` row of the room's action log, on the thread it arose in; it is answered by the first
// `master_tell` the master hands that thread after it, which is also what reaches the session as its
// next turn. No case or issue stands behind a read, and core composes no answer: it records the
// question, wakes the master (`roomAsk.asked`), and lists what still waits on it (`roomAsksOwed`).

import { and, asc, eq, gt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';

export const MASTER_ASK_TOOL = 'master_ask';

/** A question older than this is no one's wait any more: the person has long been answered or gone. */
const STALE_AFTER_MS = 3 * 24 * 60 * 60_000;

export interface RoomAskOwed {
  id: string;
  /** The room's chat id, which `master-tells` takes as `rid` where the thread is another project's room. */
  rid: string;
  thread: string;
  question: string;
  sinceMs: number;
}

/** What the master of `projectId` was asked directly and has not yet answered by handing the thread its facts. */
export async function roomAsksOwed(
  projectId: string,
  now: Date = new Date(),
): Promise<RoomAskOwed[]> {
  const since = new Date(now.getTime() - STALE_AFTER_MS);
  const rows = await db
    .select({
      id: supportActions.id,
      rid: supportRooms.rid,
      thread: supportActions.thread,
      input: supportActions.input,
      createdAt: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.tool, MASTER_ASK_TOOL),
        sql`${supportActions.input}->>'askedProjectId' = ${projectId}`,
        gt(supportActions.createdAt, since),
        sql`not exists (
          select 1 from support_actions t
          where t.room_id = ${supportActions.roomId}
            and t.thread = ${supportActions.thread}
            and t.tool = 'master_tell'
            and t.created_at > ${supportActions.createdAt}
        )`,
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  return rows.map((r) => ({
    id: r.id,
    rid: r.rid,
    thread: r.thread,
    question: String((r.input as { question?: unknown } | null)?.question ?? ''),
    sinceMs: Math.max(0, now.getTime() - r.createdAt.getTime()),
  }));
}
