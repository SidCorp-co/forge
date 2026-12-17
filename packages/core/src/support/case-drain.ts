// The cases a room's agent asked from a room, drained when the room's binding converts to its master's
// voice (ISS-1885, REQ-128 BC-14): the agent is gone, so a case still waiting on it, or on the master to
// answer it, would later hand its answer to a session that no longer exists. Each open case this room's
// agent asked is resolved with a note saying why, in the log the master reads; the person's thread stays
// the master's to answer, from the context door. A case no room agent asked from this room is untouched.

import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { caseMessages, cases } from '../db/schema-cases.js';
import { supportActions } from '../db/schema-support.js';
import type { RoomRow } from './store.js';

export const DRAINED_OUTCOME =
  "the room's binding now has its project's master as its voice: no room agent is left to carry this case's answer, so the master answers the thread itself";

/** Resolves every open case the room's agent asked from this room; returns the ids it resolved. */
export async function drainRoomCases(
  room: Pick<RoomRow, 'id' | 'principalUserId'>,
): Promise<string[]> {
  const asked = await db
    .selectDistinct({ id: sql<string>`${supportActions.output} ->> 'case'` })
    .from(supportActions)
    .where(and(eq(supportActions.roomId, room.id), eq(supportActions.tool, 'case_say')));
  const ids = asked.map((r) => r.id).filter(Boolean);
  if (ids.length === 0) return [];
  return db.transaction(async (tx) => {
    const open = await tx
      .select({ id: cases.id, projectId: cases.projectId, lastSeq: cases.lastSeq })
      .from(cases)
      .where(and(inArray(cases.id, ids), sql`${cases.state} <> 'resolved'`))
      .for('update');
    const now = new Date();
    for (const c of open) {
      await tx.insert(caseMessages).values({
        caseId: c.id,
        seq: c.lastSeq + 1,
        authorRole: 'room_agent',
        authorProjectId: c.projectId,
        authorUserId: room.principalUserId,
        move: 'resolve',
        body: DRAINED_OUTCOME,
      });
      await tx
        .update(cases)
        .set({
          state: 'resolved',
          waitingOnRole: null,
          waitingOnProjectId: null,
          followUpAt: null,
          followUpWokenAt: null,
          outcome: DRAINED_OUTCOME,
          resolvedAt: now,
          lastSeq: c.lastSeq + 1,
          updatedAt: now,
        })
        .where(eq(cases.id, c.id));
    }
    return open.map((c) => c.id);
  });
}
