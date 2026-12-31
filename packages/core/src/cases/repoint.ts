// A room's agent is gone when its binding converts to its master's voice (ISS-1885, REQ-128 BC-14): the
// cases it held move to the master of each case's project instead of being resolved. A wait on the room
// agent becomes a wait on the master, so it lands in the master's owed cases; an open case gets its
// follow-up time now (the master's owed cases carry an open case once that time has come); a wait on the
// owner, the asker or any other seat is left as it is, and so is the master's own wait on a room agent
// that still answers (`seat-absence.ts`). One log line per moved case; a case already noted is skipped.

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { caseMessages, caseParticipants, cases } from '../db/schema-cases.js';
import { seatAbsence } from './seat-absence.js';
import { emitSeatWoken } from './service.js';

export const REPOINTED_NOTE =
  'This room is now voiced by its master; the master carries this case and answers the thread itself.';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** True where the latest wait on the case was put by the master: its ask of a room agent that still answers is not carried back. */
async function masterSetTheWait(tx: Tx, caseId: string): Promise<boolean> {
  const [last] = await tx
    .select({ role: caseMessages.authorRole })
    .from(caseMessages)
    .where(and(eq(caseMessages.caseId, caseId), eq(caseMessages.move, 'wait')))
    .orderBy(desc(caseMessages.seq))
    .limit(1);
  return last?.role === 'master';
}

async function projectsWithNoRoomAgent(caseIds: readonly string[]): Promise<Set<string>> {
  const waiting = await db
    .selectDistinct({ projectId: cases.waitingOnProjectId })
    .from(cases)
    .where(and(inArray(cases.id, [...caseIds]), eq(cases.waitingOnRole, 'room_agent')));
  const none = new Set<string>();
  for (const { projectId } of waiting) {
    if (projectId && (await seatAbsence(projectId, 'room_agent'))) none.add(projectId);
  }
  return none;
}

/** Moves the unresolved cases among `caseIds` that the room's agent held to the master; returns the ids moved. */
export async function repointCasesToMaster(
  caseIds: readonly string[],
  authorUserId: string,
): Promise<string[]> {
  if (caseIds.length === 0) return [];
  const agentless = await projectsWithNoRoomAgent(caseIds);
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
      const nobody = agentless.has(c.waitingOnProjectId ?? c.projectId);
      if (onAgent && !nobody && (await masterSetTheWait(tx, c.id))) continue;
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

/** Every case waiting on the room agent, by the project whose room agent it waits on. */
export async function roomAgentWaitsByProject(): Promise<Map<string, string[]>> {
  const waiting = await db
    .select({ id: cases.id, projectId: cases.waitingOnProjectId })
    .from(cases)
    .where(and(eq(cases.state, 'waiting'), eq(cases.waitingOnRole, 'room_agent')));
  const byProject = new Map<string, string[]>();
  for (const { id, projectId } of waiting) {
    if (projectId) byProject.set(projectId, [...(byProject.get(projectId) ?? []), id]);
  }
  return byProject;
}
