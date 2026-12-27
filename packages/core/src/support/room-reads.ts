// What a room's record says of its threads, read for a master and the rooms read: who each recent
// thread is whose (ISS-969), and what a room could not take (ISS-1046). Kept apart from `store.ts`, which writes the support tables.

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';

/**
 * A room's most recent threads, newest first and at most `limit`, each with who opened it (the first
 * member to write in it, by the label the room shows), when it last moved, and the feedback filed
 * from it, FB-n (ISS-969): the read a master takes a users' thread from before it posts there.
 * `only` keeps just those threads, chosen before the newest are cut; `skip` drops the threads core
 * itself writes under (a stall wake, the session check, the top level), so a real discussion is not
 * pushed out of the newest by them (ISS-1885).
 */
export async function recentThreadsNamed(
  roomId: string,
  limit: number,
  only?: readonly string[],
  skip?: { exact: readonly string[]; prefix: readonly string[] },
): Promise<{ thread: string; asker: string | null; lastAt: Date; feedback: string[] }[]> {
  const rows = (await db.execute(sql`
    SELECT a.thread,
           (array_agg(a.actor_label ORDER BY a.created_at)
              FILTER (WHERE a.kind = 'message_in' AND a.actor_kind = 'member'))[1] AS asker,
           max(a.created_at) AS last_at,
           COALESCE((SELECT array_agg('FB-' || f.fb_seq ORDER BY f.fb_seq)
                       FROM support_feedback_links l JOIN feedback f ON f.id = l.feedback_id
                      WHERE l.room_id = ${roomId} AND l.thread = a.thread), '{}') AS feedback
      FROM support_actions a
     WHERE a.room_id = ${roomId}${
       only
         ? sql` AND a.thread IN (${sql.join(
             only.map((t) => sql`${t}`),
             sql`, `,
           )})`
         : sql``
     }${
       skip && skip.exact.length > 0
         ? sql` AND a.thread NOT IN (${sql.join(
             skip.exact.map((t) => sql`${t}`),
             sql`, `,
           )})`
         : sql``
     }${sql.join(
       (skip?.prefix ?? []).map((p) => sql` AND a.thread NOT LIKE ${`${p}%`}`),
       sql``,
     )}
     GROUP BY a.thread
     ORDER BY max(a.created_at) DESC
     LIMIT ${limit}
  `)) as unknown as {
    thread: string;
    asker: string | null;
    last_at: Date | string;
    feedback: string[];
  }[];
  return rows.map((r) => ({
    thread: r.thread,
    asker: r.asker,
    lastAt: new Date(r.last_at),
    feedback: r.feedback,
  }));
}

/**
 * The member messages each of a project's rooms could not take in the last day (ISS-1046), one row
 * per room and cause, with how many and the newest: what the project's master is told once. A history
 * read that failed is no member's message; `unrunRoomChecksOf` reads those.
 */
export async function unhandledMessagesOf(
  projectId: string,
  since: Date,
): Promise<{ roomId: string; rid: string; code: string; count: number; lastAt: string }[]> {
  const rows = (await db.execute(sql`
    SELECT a.room_id, r.rid, a.output->>'code' AS code, count(*)::int AS n, max(a.created_at) AS last_at
      FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
     WHERE a.project_id = ${projectId} AND a.kind = 'refused' AND a.tool = 'message_unhandled'
       AND a.created_at >= ${since.toISOString()}::timestamptz
       AND a.input->>'backfill' IS DISTINCT FROM 'true'
     GROUP BY a.room_id, r.rid, a.output->>'code'
     ORDER BY max(a.created_at) DESC
  `)) as unknown as {
    room_id: string;
    rid: string;
    code: string | null;
    n: number;
    last_at: Date | string;
  }[];
  return rows.map((r) => ({
    roomId: r.room_id,
    rid: r.rid,
    code: r.code ?? 'UNKNOWN',
    count: r.n,
    lastAt: new Date(r.last_at).toISOString(),
  }));
}

/**
 * Each of a project's rooms whose history read failed since `since` with no read of it succeeding
 * after (ISS-2283): the newest failure, with what answered and who can put it right.
 */
export async function unrunRoomChecksOf(projectId: string, since: Date) {
  const rows = (await db.execute(sql`
    SELECT DISTINCT ON (a.room_id) a.room_id, r.rid, a.output->>'code' AS code,
           COALESCE(a.output->>'answered', a.output->>'detail') AS answered,
           a.output->>'putRight' AS put_right, a.created_at
      FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
     WHERE a.project_id = ${projectId} AND a.kind = 'refused' AND a.tool = 'message_unhandled'
       AND a.input->>'backfill' = 'true' AND a.created_at >= ${since.toISOString()}::timestamptz
       AND NOT EXISTS (
         SELECT 1 FROM support_actions s
          WHERE s.room_id = a.room_id AND s.kind = 'operation' AND s.tool = 'room_backfill'
            AND s.created_at > a.created_at)
     ORDER BY a.room_id, a.created_at DESC
  `)) as unknown as {
    room_id: string;
    rid: string;
    code: string;
    answered: string;
    put_right: string | null;
    created_at: Date | string;
  }[];
  return rows.map((r) => ({
    roomId: r.room_id,
    rid: r.rid,
    code: r.code,
    count: 1,
    lastAt: new Date(r.created_at).toISOString(),
    check: { answered: r.answered, ...(r.put_right ? { putRight: r.put_right } : {}) },
  }));
}
