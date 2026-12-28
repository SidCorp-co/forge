// Which project an owner notice about a room thread is for (ISS-2288): the project whose thread it is,
// as the shared room's binding records it, else as the thread's reach placed it, so another project's
// thread in Forge-Communicate is told to that project and not to the room's own. The room's project
// takes it only where nobody of the thread's project is placed to take it (no master, stood down,
// silent): forge was told of other projects' unanswered threads their masters had already answered.

import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { masterServingOf, readStandDown, standDownSaid } from '../masters/index.js';
import type { RoomRow } from './store.js';
import { projectOfThread } from './technical-channel.js';
import { projectSlugsOfRecordedThreads } from './thread.js';

/** Why nobody of the project is there to take a room's message, or null where its master serves. */
export async function masterAbsence(projectId: string): Promise<string | null> {
  const down = await readStandDown(projectId);
  if (down) return `its master is ${standDownSaid(down)}`;
  const serving = await masterServingOf(projectId);
  if (serving === 'none') return 'no master is placed for it';
  return serving === 'silent' ? "its master's box has gone silent" : null;
}

/** The projects the newest member message of `thread` was voiced to: the thread's placement. */
async function threadReach(roomId: string, thread: string): Promise<string[]> {
  const [row] = await db
    .select({ projects: sql<unknown>`${supportActions.output}->'voiced'->'projects'` })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, roomId),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  return Array.isArray(row?.projects)
    ? row.projects.filter((p): p is string => typeof p === 'string')
    : [];
}

/**
 * The project a notice about `thread` of `room` is handed to: the thread's own project where its
 * master is placed to take it, else `room`'s. `reach`, where the caller holds it, is the thread's
 * placement; else the newest member message's is read.
 */
export async function noticeProjectOf(
  room: RoomRow,
  thread: string,
  reach?: readonly string[],
): Promise<string> {
  const recorded = (await projectSlugsOfRecordedThreads(room)).has(thread);
  const owners = recorded
    ? [await projectOfThread(room, thread)]
    : (reach ?? (await threadReach(room.id, thread)));
  for (const projectId of owners) {
    if (projectId === room.projectId) return projectId;
    if (!(await masterAbsence(projectId))) return projectId;
  }
  return room.projectId;
}
