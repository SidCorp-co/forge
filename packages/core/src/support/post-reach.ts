// Which rooms a project can post in now: the one rule the master's post door and its owed list both
// read (ISS-2288 c106), so nothing is owed to a project whose post the door would refuse.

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

/** Every room the project's bindings answer now, of any kind, with who reads each. */
export async function postableRoomsOf(projectId: string): Promise<Postable[]> {
  const rooms = await roomsOfProject(projectId);
  const bound = await Promise.all(
    rooms.map(async (room) =>
      (await roomIsBound(room)) ? { room, team: await teamOnlyRoom(room) } : null,
    ),
  );
  return bound.filter((r): r is Postable => r !== null);
}

/**
 * The project's postable rooms, with a room `rid` names that its binding names but nobody declared
 * declared now and among them (ISS-933). A room is declared when its binding changes or its first
 * message arrives, so a room bound before either, or whose declaration failed, has none; an unchanged
 * save of the binding declares nothing, so a refusal sending an admin to save it again would stand
 * forever. The declaration is idempotent: two posts declaring at once declare one room.
 */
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

/**
 * The rooms of a channel agent whose binding names this project in `agent.projects` (ISS-1230). A
 * group answered by one binding is never bound by a second (`SUPPORT_ROOM_ANSWERED_TWICE`), whose
 * remedy is to name the other projects there; each one so named posts its master's results into
 * that room too, on the room's record. Naming it took an admin of the named project (ISS-874).
 * With them, each operations room a sibling binds for the whole organization (`scope: forge`): every
 * project of it has its own thread there, recorded on that binding (ISS-1242, Forge-Communicate).
 */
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
        // a room whose binding gives this project's master the voice is its to post in (ISS-1885), unless kept to its home
        (!homeOnly(room) && ((await masterVoiceOf(room))?.projects ?? []).includes(self.slug));
      if (!follows) continue;
      if (await roomIsBound(room)) out.push({ room, team: await teamOnlyRoom(room) });
    }
  }
  return out;
}

/** An operations room every project of its home's organization shares, one thread each. */
export const isShared = (room: RoomRow) => room.kind === 'operations' && room.scope === 'forge';

/** The shared operations rooms another project of the organization binds, which this project posts in too (ISS-1439). */
export async function sharedRoomsOf(projectId: string): Promise<RoomRow[]> {
  return (await followedRoomsOf(projectId)).filter((f) => isShared(f.room)).map((f) => f.room);
}

/**
 * Every room a master's post reaches, its project's own first, and of them the rooms it only
 * follows: a channel agent's naming it in `agent.projects` (ISS-1230), or an operations room its
 * organization shares (ISS-1242). The thread read beside the post reaches the same (ISS-1406).
 */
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

/** Whether a post of `projectId` in `rid` would pass the door's room rule, asked without declaring anything. */
export async function postsIn(
  projectId: string,
  rid: string,
  reached: readonly Postable[],
): Promise<boolean> {
  return reached.some((r) => r.room.rid === rid) || (await boundButUndeclared(projectId, rid));
}
