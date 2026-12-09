// Reuse hits per room (ISS-1717 criterion 28, from ISS-1677): the settled records `case-reuse.ts` handed
// into a room's turns, counted per room for the reply metrics. A count, never a bar. Kept apart from
// `case-reuse.ts` so the metrics read it without that file's store and knowledge imports.

import { and, eq, gte, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { CASE_REUSE_TOOL } from './case-reuse-tool.js';

/** Reuse hits per room (by its group id) over `[since, until)`, narrowed to one project where named. */
export async function reuseHitsPerRoom(
  since: Date,
  until: Date,
  projectId?: string,
): Promise<Map<string, number>> {
  const rows = await db
    .select({ rid: supportRooms.rid, hits: sql<number>`count(*)::int` })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'operation'),
        eq(supportActions.tool, CASE_REUSE_TOOL),
        gte(supportActions.createdAt, since),
        lt(supportActions.createdAt, until),
        ...(projectId ? [eq(supportActions.projectId, projectId)] : []),
      ),
    )
    .groupBy(supportRooms.rid);
  return new Map(rows.map((r) => [r.rid, r.hits]));
}
