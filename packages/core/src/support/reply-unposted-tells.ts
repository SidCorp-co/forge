// A master's hand-over the room bot's turn ended with no post for (ISS-1585), counted per room for the
// reply bars (`reply-metrics.ts:barBreaches`, rule `tell_unposted`). The record is written by
// `tell-outcome.ts:recordUnpostedTells` when the turn ends; a row here is a master who said "told" and
// a person who heard nothing, counted and never read.

import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { EDIT_TOOL, SUPPORT_EDIT_WINDOW_MINUTES } from './edit-tool.js';

/** The tool of the record a turn leaves when it ended with no post for a hand-over (`tell-outcome.ts`). */
export const TELL_UNPOSTED = 'tell_unposted';

const USER_ROOM_KINDS = ['support', 'agent'] as const;

/** The rooms the users read where a hand-over ended unposted over `[since, until)`, and how many. */
export async function readUnpostedTells(
  since: Date,
  until: Date,
  projectId?: string,
): Promise<Map<string, number>> {
  const rows = await db
    .select({ rid: supportRooms.rid })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'refused'),
        eq(supportActions.tool, TELL_UNPOSTED),
        inArray(supportRooms.kind, [...USER_ROOM_KINDS]),
        gte(supportActions.createdAt, since),
        lt(supportActions.createdAt, until),
        ...(projectId ? [eq(supportActions.projectId, projectId)] : []),
      ),
    );
  const counts = new Map<string, number>();
  for (const { rid } of rows) counts.set(rid, (counts.get(rid) ?? 0) + 1);
  return counts;
}

/** The rows an unposted-tell count reads from, per room: `rid` for each. */
const countByRoom = (rows: readonly { rid: string }[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const { rid } of rows) counts.set(rid, (counts.get(rid) ?? 0) + 1);
  return counts;
};

/**
 * The rooms the users read where a master's hand-over was answered only by an edit of an earlier post
 * (ISS-1588, `tell-outcome.ts` state `edited`) over `[since, until)`, and how many. An edit notifies
 * nobody and keeps the post's old time, so the reader was probably never told. Read, never refused.
 */
export async function readEditedTells(
  since: Date,
  until: Date,
  projectId?: string,
): Promise<Map<string, number>> {
  const rows = await db
    .select({ rid: supportRooms.rid })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.tool, 'master_tell'),
        inArray(supportRooms.kind, [...USER_ROOM_KINDS]),
        gte(supportActions.deliveredAt, since),
        lt(supportActions.deliveredAt, until),
        ...(projectId ? [eq(supportActions.projectId, projectId)] : []),
        sql`exists (
          select 1 from support_actions e
          where e.room_id = ${supportActions.roomId} and e.thread = ${supportActions.thread}
            and e.kind = 'operation' and e.actor_kind = 'session' and e.tool = ${EDIT_TOOL}
            and e.created_at >= ${supportActions.deliveredAt})`,
        sql`not exists (
          select 1 from support_actions p
          where p.room_id = ${supportActions.roomId} and p.thread = ${supportActions.thread}
            and p.created_at >= ${supportActions.deliveredAt}
            and (p.kind = 'routed' or (p.kind = 'reply' and p.actor_kind = 'session')))`,
      ),
    );
  return countByRoom(rows);
}

/**
 * The rooms the users read where an edit came after a master's hand-over to a post older than the
 * taught window (`SUPPORT_EDIT_WINDOW_MINUTES`) over `[since, until)`, and how many (ISS-1588): the edit
 * of a late post is where new facts hide from the reader. Counted, never refused.
 */
export async function readLateEdits(
  since: Date,
  until: Date,
  projectId?: string,
): Promise<Map<string, number>> {
  const rows = await db
    .select({ rid: supportRooms.rid })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'operation'),
        eq(supportActions.actorKind, 'session'),
        eq(supportActions.tool, EDIT_TOOL),
        inArray(supportRooms.kind, [...USER_ROOM_KINDS]),
        gte(supportActions.createdAt, since),
        lt(supportActions.createdAt, until),
        ...(projectId ? [eq(supportActions.projectId, projectId)] : []),
        sql`exists (
          select 1 from support_actions r
          where r.room_id = ${supportActions.roomId} and r.kind = 'reply'
            and r.external_id = ${supportActions.externalId}
            and r.created_at < ${supportActions.createdAt} - ${SUPPORT_EDIT_WINDOW_MINUTES} * interval '1 minute')`,
        sql`exists (
          select 1 from support_actions t
          where t.room_id = ${supportActions.roomId} and t.thread = ${supportActions.thread}
            and t.kind = 'message_in' and t.tool = 'master_tell'
            and t.delivered_at is not null and t.delivered_at <= ${supportActions.createdAt})`,
      ),
    );
  return countByRoom(rows);
}

/** The three per-room counts of a hand-over that reached no reader as a post (ISS-1585, ISS-1588). */
export interface TellCounts {
  unposted: Map<string, number>;
  edited: Map<string, number>;
  late: Map<string, number>;
}

export async function readTellCounts(
  since: Date,
  until: Date,
  projectId?: string,
): Promise<TellCounts> {
  return {
    unposted: await readUnpostedTells(since, until, projectId),
    edited: await readEditedTells(since, until, projectId),
    late: await readLateEdits(since, until, projectId),
  };
}

/** Every room any of the counts names. */
export const tellRooms = (t: TellCounts): string[] =>
  Object.values(t).flatMap((counts) => [...counts.keys()]);
