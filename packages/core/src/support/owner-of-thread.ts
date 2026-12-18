// Who the owner is where a message was written (ISS-1685). A room's binding names its owner
// (`grants.owner`); an operations room's binding names one in `operations.owner` (ISS-1951), read after
// the project's own channel agent's, because the room is shared: the owner of a
// message written in a project's own technical thread is the one its channel agent binding names.
// Reading the operations room's own binding left him null there, so his gathered or dropped message
// counted only where it also named the bot, and 29 of 35 of his technical-thread messages did not.

import { orgSiblingProjects } from '../projects/index.js';
import { grantsOf, supportConfigOf } from './grants.js';
import { heldRoomsOfProject } from './rooms.js';
import type { RoomRow } from './store.js';
import { projectsOfRecordedThreads } from './thread.js';

/**
 * The chat account `room`'s agent reads as the owner for `projectId`: the owner its own binding
 * names; in an operations room, which names none, the owner the project's channel agent binding
 * names (ISS-1347). Null where nobody is named.
 */
export async function ownerForProject(room: RoomRow, projectId: string): Promise<string | null> {
  if (room.kind !== 'operations') return grantsOf(await supportConfigOf(room)).owner ?? null;
  for (const agent of (await heldRoomsOfProject(projectId)).filter((r) => r.kind === 'agent')) {
    const owner = grantsOf(await supportConfigOf(agent)).owner;
    if (owner) return owner;
  }
  // no project channel agent names one: the owner the operations binding itself names (ISS-1951)
  return grantsOf(await supportConfigOf(room)).owner ?? null;
}

/** The owner of a message written in `thread` of `room`: a project's technical thread reads that project's owner. */
export async function ownerOfThread(room: RoomRow, thread: string): Promise<string | null> {
  if (room.kind !== 'operations') return ownerForProject(room, room.projectId);
  const slug = (await projectsOfRecordedThreads(room)).get(thread);
  const project = slug
    ? (await orgSiblingProjects(room.projectId)).find((p) => p.slug === slug)?.id
    : undefined;
  return ownerForProject(room, project ?? room.projectId);
}
