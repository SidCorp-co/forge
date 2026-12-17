// A room's agent is gone when its binding converts to its master's voice (ISS-1885, REQ-128 BC-14): the
// cases it held move to the master of each case's project instead of being resolved. A wait on the room
// agent becomes a wait on the master, so it lands in the master's owed cases; an open case gets its
// follow-up time now (the master's owed cases carry an open case once that time has come); a wait on the
// owner, the asker or any other seat is left as it is. Each moved case gets one log line saying so.
// Idempotent: a case that already carries the line or no longer waits on the room agent is skipped.

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { caseMessages, caseParticipants, cases } from '../db/schema-cases.js';
import { emitSeatWoken } from './service.js';

export const REPOINTED_NOTE =
  'This room is now voiced by its master; the master carries this case and answers the thread itself.';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** True where the latest wait on the case was put by the master: a master's ask of a room agent is never carried back. */
async function masterSetTheWait(tx: Tx, caseId: string): Promise<boolean> {
  const [last] = await tx
    .select({ role: caseMessages.authorRole })
    .from(caseMessages)
    .where(and(eq(caseMessages.caseId, caseId), eq(caseMessages.move, 'wait')))
    .orderBy(desc(caseMessages.seq))
    .limit(1);
  return last?.role === 'master';
}

/** Moves the unresolved cases among `caseIds` that the room's agent held to the master; returns the ids moved. */
export async function repointCasesToMaster(
  caseIds: readonly string[],
  authorUserId: string,
): Promise<string[]> {
  if (caseIds.length === 0) return [];
  return db.transaction(async (tx) => {
    const unresolved = await tx
      .select()
      .from(cases)
      .where(and(inArray(cases.id, [...caseIds]), sql`${cases.state} <> 'resolved'`))
      .for('update');
    const moved: string[] = [];
    const now = new Date();
    for (const c of unresolved) {
      const onAgent = c.state === 'waiting' && c.waitingOnRole === 'room_agent';
      const open = c.state === 'open';
      if (!onAgent && !open) continue; // owner, asker, master and peer waits stay as they are
      if (onAgent && (await masterSetTheWait(tx, c.id))) continue; // the master asked the room agent: its wait stays
      const [noted] = await tx
        .select({ id: caseMessages.id })
        .from(caseMessages)
        .where(and(eq(caseMessages.caseId, c.id), eq(caseMessages.body, REPOINTED_NOTE)))
        .limit(1);
      if (noted && !onAgent) continue;
      const seq = c.lastSeq + 1;
      await tx.insert(caseMessages).values({
        caseId: c.id,
        seq,
        authorRole: 'room_agent',
        authorProjectId: c.projectId,
        authorUserId,
        move: onAgent ? 'wait' : 'say',
        body: REPOINTED_NOTE,
      });
      await tx
        .update(cases)
        .set({
          ...(onAgent ? { waitingOnRole: 'master' as const, waitingOnProjectId: c.projectId } : {}),
          ...(open && !c.followUpAt ? { followUpAt: now, followUpWokenAt: null } : {}),
          lastSeq: seq,
          updatedAt: now,
        })
        .where(eq(cases.id, c.id));
      if (onAgent) {
        await tx
          .insert(caseParticipants)
          .values({ caseId: c.id, role: 'master', projectId: c.projectId })
          .onConflictDoNothing();
        await emitSeatWoken(
          tx,
          c.id,
          c.projectId,
          { role: 'master', projectId: c.projectId },
          'waiting',
        );
      }
      moved.push(c.id);
    }
    return moved;
  });
}
