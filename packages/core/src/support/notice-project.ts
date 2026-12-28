// A notice about a room thread goes to the thread's own project where its master is placed (ISS-2288).

import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { masterServingOf, readStandDown, standDownSaid } from '../masters/index.js';
import type { RoomRow } from './store.js';
import { projectOfThread } from './technical-channel.js';
import { projectSlugsOfRecordedThreads } from './thread.js';

export async function masterAbsence(projectId: string): Promise<string | null> {
  const down = await readStandDown(projectId);
  if (down) return `its master is ${standDownSaid(down)}`;
  const serving = await masterServingOf(projectId);
  if (serving === 'none') return 'no master is placed for it';
  return serving === 'silent' ? "its master's box has gone silent" : null;
}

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

export async function threadOwnersOf(
  room: RoomRow,
  thread: string,
  reach?: readonly string[],
): Promise<readonly string[]> {
  if ((await projectSlugsOfRecordedThreads(room)).has(thread)) {
    return [await projectOfThread(room, thread)];
  }
  return reach ?? (await threadReach(room.id, thread));
}

export async function noticeProjectOf(
  room: RoomRow,
  thread: string,
  reach?: readonly string[],
): Promise<string> {
  for (const projectId of await threadOwnersOf(room, thread, reach)) {
    if (projectId === room.projectId) return projectId;
    if (!(await masterAbsence(projectId))) return projectId;
  }
  return room.projectId;
}
