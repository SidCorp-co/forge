// A master's hand-over the room bot's turn ended with no post for (ISS-1585), counted per room for the
// reply bars (`reply-metrics.ts:barBreaches`, rule `tell_unposted`). The record is written by
// `tell-outcome.ts:recordUnpostedTells` when the turn ends; a row here is a master who said "told" and
// a person who heard nothing, counted and never read.

import { and, eq, gte, inArray, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';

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
