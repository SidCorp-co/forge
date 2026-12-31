// A case resolved while its asker heard nothing since its answer (ISS-2391): read for the master's
// pass, which names the thread to tell them in. Told is the one definition of an answered thread
// (`thread-answer.ts:answersThread`), on any binding's record of the group; it writes nothing.

import { and, asc, eq, isNotNull, lte, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { cases } from '../db/schema-cases.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { answersThread } from './thread-answer.js';

/** The time a room agent's own turn has to tell the asker before the master is asked to. */
const TELL_GRACE_MS = 10 * 60_000;

/** When the answer stood: the latest say of a seat that is not the room agent's, else the resolve. */
const answeredAt = sql`coalesce(
  (SELECT max(m.created_at) FROM case_messages m
    WHERE m.case_id = ${cases.id} AND m.author_role <> 'room_agent'),
  ${cases.resolvedAt})`;

export interface CaseUntoldRow {
  id: string;
  title: string;
  rid: string;
  thread: string;
  message: string;
}

export async function casesUntold(
  projectId: string,
  now: Date = new Date(),
): Promise<CaseUntoldRow[]> {
  const rows = await db
    .select({
      id: cases.id,
      title: cases.title,
      rid: cases.originRid,
      thread: cases.originThread,
      message: cases.originMessageId,
    })
    .from(cases)
    .where(
      and(
        eq(cases.projectId, projectId),
        eq(cases.state, 'resolved'),
        isNotNull(cases.originRid),
        lte(cases.resolvedAt, new Date(now.getTime() - TELL_GRACE_MS)),
        sql`EXISTS (SELECT 1 FROM ${supportRooms} WHERE ${supportRooms.rid} = ${cases.originRid})`,
        sql`NOT EXISTS (
          SELECT 1 FROM ${supportActions}
            JOIN ${supportRooms} ON ${supportRooms.id} = ${supportActions.roomId}
           WHERE ${supportRooms.rid} = ${cases.originRid}
             AND ${supportActions.thread} = ${cases.originThread}
             AND ${supportActions.createdAt} >= ${answeredAt}
             AND ${answersThread})`,
      ),
    )
    .orderBy(asc(cases.resolvedAt), asc(cases.id));
  return rows as CaseUntoldRow[];
}
