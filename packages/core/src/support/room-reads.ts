// What a room's record says of its threads, read for a master and the rooms read: who each recent
// thread is whose (ISS-969), and what a room could not take (ISS-1046). Kept apart from `store.ts`, which writes the support tables.

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { answersThread, MASTER_SETTLE } from './thread-answer.js';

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

export const RECEIVER_ALERT_AT = 3;

type UnhandledRow = {
  room_id: string;
  rid: string;
  code: string | null;
  n: number;
  last_at: Date | string;
  first_at: Date | string;
  newest: { from: string | null; thread: string; message: string | null; at: string }[] | null;
  cause: string | null;
};

/**
 * The member messages each of a project's rooms could not take in the last day and nothing took in or answered since, newest five named (ISS-1046, ISS-2288 c182),
 * and each room whose receiver failed repeatedly since it last placed one, with its commonest cause (c184).
 */
export async function unhandledMessagesOf(projectId: string, since: Date) {
  const from = since.toISOString();
  const rows = (await db.execute(sql`
    WITH refused AS (
      SELECT a.id, a.room_id, r.rid, a.thread, a.created_at, a.output->>'code' AS code,
             a.input->>'from' AS sender, a.input->>'message' AS message
        FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
       WHERE a.project_id = ${projectId} AND a.kind = 'refused' AND a.tool = 'message_unhandled'
         AND a.created_at >= ${from}::timestamptz
         AND a.input->>'backfill' IS DISTINCT FROM 'true'
         AND NOT EXISTS (
           SELECT 1 FROM support_actions t JOIN support_rooms h ON h.id = t.room_id
            WHERE h.rid = r.rid AND t.kind = 'message_in' AND t.external_id = a.input->>'message')
         AND NOT EXISTS (
           SELECT 1 FROM support_actions JOIN support_rooms h ON h.id = support_actions.room_id
            WHERE h.rid = r.rid AND support_actions.thread = a.thread
              AND support_actions.created_at > a.created_at AND ${answersThread}
              AND (support_actions.tool IS DISTINCT FROM ${MASTER_SETTLE}
                   OR support_actions.input->'answers' ? a.id::text))
    ), placed AS (
      SELECT m.room_id, max((m.output->'receiver'->>'at')::timestamptz) AS at
        FROM support_actions m
       WHERE m.project_id = ${projectId} AND m.kind = 'message_in'
         AND m.created_at >= ${from}::timestamptz - interval '1 day'
         AND m.output->'receiver'->>'state' = 'placed'
       GROUP BY m.room_id
    ), failing AS (
      SELECT a.room_id, r.rid, a.created_at, a.output->>'cause' AS cause
        FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
        LEFT JOIN placed p ON p.room_id = a.room_id
       WHERE a.project_id = ${projectId} AND a.kind = 'refused' AND a.tool = 'receiver_failed'
         AND a.output->>'code' = 'RECEIVER_FAILED' AND a.created_at >= ${from}::timestamptz
         AND (p.at IS NULL OR a.created_at > p.at)
    )
    SELECT room_id, rid, code, count(*)::int AS n, max(created_at) AS last_at, min(created_at) AS first_at,
           jsonb_path_query_array(jsonb_agg(jsonb_build_object('from', sender, 'thread', thread,
             'message', message, 'at', created_at) ORDER BY created_at DESC), '$[0 to 4]') AS newest,
           NULL::text AS cause
      FROM refused GROUP BY room_id, rid, code
    UNION ALL
    SELECT room_id, rid, 'RECEIVER_FAILED', count(*)::int, max(created_at), min(created_at), NULL,
           mode() WITHIN GROUP (ORDER BY cause)
      FROM failing GROUP BY room_id, rid HAVING count(*) >= ${RECEIVER_ALERT_AT}
     ORDER BY last_at DESC
  `)) as unknown as UnhandledRow[];
  return rows.map((r) => ({
    projectId,
    roomId: r.room_id,
    rid: r.rid,
    code: r.code ?? 'UNKNOWN',
    count: r.n,
    lastAt: new Date(r.last_at).toISOString(),
    firstAt: new Date(r.first_at).toISOString(),
    ...(r.newest
      ? {
          messages: r.newest.map((m) => ({
            from: m.from ?? 'someone',
            thread: m.thread,
            message: m.message ?? '',
            at: new Date(m.at).toISOString(),
          })),
        }
      : {}),
    ...(r.cause !== null || r.code === 'RECEIVER_FAILED' ? { cause: r.cause ?? 'unnamed' } : {}),
  }));
}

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
