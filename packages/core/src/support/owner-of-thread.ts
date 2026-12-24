// Who the owner is where a message was written (ISS-1685). A room's binding names its owner
// (`grants.owner`); an operations room's binding names one in `operations.owner` (ISS-1951), read after
// the project's own channel agent's, because the room is shared: the owner of a
// message written in a project's own technical thread is the one its channel agent binding names.
// Reading the operations room's own binding left him null there, so his gathered or dropped message
// counted only where it also named the bot, and 29 of 35 of his technical-thread messages did not.

import { orgSiblingProjects } from '../projects/index.js';
import { grantsOf, supportConfigOf } from './grants.js';
import { masterVoiceOf } from './master-voice.js';
import { heldRoomsOfProject } from './rooms.js';
import type { RoomRow } from './store.js';
import { projectSlugsOfRecordedThreads } from './thread.js';

/**
 * The chat account `room`'s agent reads as the owner for `projectId`: the owner its own binding
 * names; in an operations room, which names none, the owner the project's voiced binding names (ISS-1347), then the operations binding's own (ISS-1951). Null where nobody is named.
 */
export async function ownerForProject(room: RoomRow, projectId: string): Promise<string | null> {
  if (room.kind !== 'operations') return grantsOf(await supportConfigOf(room)).owner ?? null;
  for (const voiced of await heldRoomsOfProject(projectId)) {
    if (voiced.kind === 'operations' || !(await masterVoiceOf(voiced))) continue;
    const owner = grantsOf(await supportConfigOf(voiced)).owner;
    if (owner) return owner;
  }
  // no voiced room of the project names one: the owner the operations binding itself names (ISS-1951)
  return grantsOf(await supportConfigOf(room)).owner ?? null;
}

/**
 * The owners of a message written in `thread` of `room`: a project's technical thread reads that
 * project's owner. A thread several projects record (ISS-2193) is each one's, so each project's owner
 * is his there; one owner naming two projects is listed once. Never empty for an operations room that
 * names an owner somewhere; empty where nobody is named.
 */
export async function ownersOfThread(room: RoomRow, thread: string): Promise<string[]> {
  if (room.kind !== 'operations') return orNone(await ownerForProject(room, room.projectId));
  const slugs = (await projectSlugsOfRecordedThreads(room)).get(thread) ?? [];
  const siblings = slugs.length > 0 ? await orgSiblingProjects(room.projectId) : [];
  const ids = slugs.flatMap((slug) => siblings.find((p) => p.slug === slug)?.id ?? []);
  const owners = await Promise.all(
    (ids.length > 0 ? ids : [room.projectId]).map((id) => ownerForProject(room, id)),
  );
  return [...new Set(owners.flatMap((o) => (o ? [o] : [])))];
}

const orNone = (owner: string | null): string[] => (owner ? [owner] : []);
