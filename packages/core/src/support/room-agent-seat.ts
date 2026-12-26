// Whether a project's rooms hold a room agent to take a case's room_agent seat (FB-1531): a room its
// master voices runs no room session (ISS-1885), so where every room of the project is voiced, a case
// waiting on the room agent is owed by nobody. Handed to the cases domain at boot (`support-ports.ts`).

import type { CaseRole } from '@forge/contracts/cases';
import { masterVoiceOf } from './master-voice.js';
import { roomsOfProject } from './store.js';

/** Why nobody takes `role` for the project, or null where a room agent can (or the project binds no room). */
export async function roomAgentAbsence(projectId: string, role: CaseRole): Promise<string | null> {
  if (role !== 'room_agent') return null;
  const rooms = await roomsOfProject(projectId);
  if (rooms.length === 0) return null;
  for (const room of rooms) if (!(await masterVoiceOf(room))) return null;
  return `no room agent answers in this project's ${rooms.length === 1 ? 'room' : 'rooms'} (${rooms.map((r) => r.rid).join(', ')}): its master voices ${rooms.length === 1 ? 'it' : 'every one'} and runs no room session`;
}
