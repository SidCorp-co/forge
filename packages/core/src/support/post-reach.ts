// The one rule of which rooms a project can post in, read by the post door and the owed list (ISS-2288).

import { orgSiblingProjects } from '../projects/index.js';
import { teamOnlyRoom } from './grants.js';
import { masterVoiceOf } from './master-voice.js';
import { agentProjectSlugs } from './ops-scope.js';
import { homeOnly } from './room-home.js';
import { boundButUndeclared, declareSupportRooms, roomIsBound } from './rooms.js';
import { type RoomRow, roomsOfProject } from './store.js';

export interface Postable {
  room: RoomRow;
  team: boolean;
}

export async function postableRoomsOf(projectId: string): Promise<Postable[]> {
  const rooms = await roomsOfProject(projectId);
  const bound = await Promise.all(
    rooms.map(async (room) =>
      (await roomIsBound(room)) ? { room, team: await teamOnlyRoom(room) } : null,
    ),
  );
  return bound.filter((r): r is Postable => r !== null);
}

async function postableRoomsNaming(
  projectId: string,
  rid: string | undefined,
): Promise<Postable[]> {
  const rooms = await postableRoomsOf(projectId);
  if (!rid || rooms.some((r) => r.room.rid === rid)) return rooms;
  if (!(await boundButUndeclared(projectId, rid))) return rooms;
  await declareSupportRooms(projectId);
  return postableRoomsOf(projectId);
}

async function followedRoomsOf(projectId: string): Promise<Postable[]> {
  const siblings = await orgSiblingProjects(projectId);
  const self = siblings.find((p) => p.id === projectId);
  if (!self) return [];
  const out: Postable[] = [];
  for (const home of siblings) {
    if (home.id === projectId) continue;
    for (const room of await roomsOfProject(home.id)) {
      const follows =
        isShared(room) ||
        (await agentProjectSlugs(room)).includes(self.slug) ||
        (!homeOnly(room) && ((await masterVoiceOf(room))?.projects ?? []).includes(self.slug));
      if (!follows) continue;
      if (await roomIsBound(room)) out.push({ room, team: await teamOnlyRoom(room) });
    }
  }
  return out;
}

export const isShared = (room: RoomRow) => room.kind === 'operations' && room.scope === 'forge';

export async function sharedRoomsOf(projectId: string): Promise<RoomRow[]> {
  return (await followedRoomsOf(projectId)).filter((f) => isShared(f.room)).map((f) => f.room);
}

export async function masterReach(
  projectId: string,
  rid: string | undefined,
): Promise<{ rooms: Postable[]; own: Postable[]; followed: Postable[] }> {
  const own = await postableRoomsNaming(projectId, rid);
  const followed = (await followedRoomsOf(projectId)).filter(
    (f) => !own.some((o) => o.room.rid === f.room.rid),
  );
  return { rooms: [...own, ...followed], own, followed };
}

export async function postsIn(
  projectId: string,
  rid: string,
  reached: readonly Postable[],
): Promise<boolean> {
  return reached.some((r) => r.room.rid === rid) || (await boundButUndeclared(projectId, rid));
}
