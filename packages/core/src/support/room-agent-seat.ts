// Whether a project's rooms hold a room agent to take a case's room_agent seat (FB-1531): a room its
// master voices runs no room session (ISS-1885), so where every room the project reaches, its own or the
// operations room its organization shares with it, is voiced, a case waiting on the room agent is owed by
// nobody. One reading for the refusal of such a wait (handed to the cases domain at boot,
// `support-ports.ts`) and for carrying one already standing to the master (`case-repoint.ts`).

import type { CaseRole } from '@forge/contracts/cases';
import { repointCasesToMaster, roomAgentWaitsByProject } from '../cases/index.js';
import { masterVoiceOf } from './master-voice.js';
import { namedWorkingRoom, sharedRoomOf } from './project-thread.js';
import { roomIsBound } from './rooms.js';
import { type RoomRow, roomsOfProject } from './store.js';

/** The rooms a room agent of the project would answer in: its own its bindings still name, then the operations room it shares. */
async function roomsReached(projectId: string): Promise<RoomRow[]> {
  const reached: RoomRow[] = [];
  for (const own of await roomsOfProject(projectId)) if (await roomIsBound(own)) reached.push(own);
  for (const lent of [await namedWorkingRoom(projectId), await sharedRoomOf(projectId)]) {
    if (lent && !reached.some((r) => r.id === lent.id)) reached.push(lent);
  }
  return reached;
}

/** The rooms the project reaches where every one is voiced, so no room agent is left; null where one answers or it reaches none. */
export async function roomsWithNoAgent(projectId: string): Promise<RoomRow[] | null> {
  const rooms = await roomsReached(projectId);
  if (rooms.length === 0) return null;
  for (const room of rooms) if (!(await masterVoiceOf(room))) return null;
  return rooms;
}

/** Why nobody takes `role` for the project, or null where a room agent can (or the project reaches no room). */
export async function roomAgentAbsence(projectId: string, role: CaseRole): Promise<string | null> {
  if (role !== 'room_agent') return null;
  const rooms = await roomsWithNoAgent(projectId);
  if (!rooms) return null;
  return `no room agent answers in the ${rooms.length === 1 ? 'room' : 'rooms'} this project reaches (${rooms.map((r) => r.rid).join(', ')}): each is voiced and runs no room session`;
}

/** Each wait on the room agent of a project with none left, carried though no voiced room's agent said in it (BC-14). */
export async function repointAgentlessWaits(): Promise<number> {
  let n = 0;
  for (const [projectId, ids] of await roomAgentWaitsByProject()) {
    const rooms = await roomsWithNoAgent(projectId);
    if (rooms?.[0]) n += (await repointCasesToMaster(ids, rooms[0].principalUserId)).length;
  }
  return n;
}
