// Where a project posts in a shared operations room another project binds (ISS-1242, ISS-1439): its
// own recorded thread, or a thread it has standing in; any other is refused by name.

import { findBindingWithConnectionById } from '../integrations/index.js';
import type { RocketChatBindingConfig } from '../integrations/rocketchat/index.js';
import { no, type Outcome } from './outcome.js';
import { type RoomRow, threadMembers } from './store.js';
import { topLevelThreadOf } from './thread.js';

/**
 * Whether a project has standing in `thread` of a shared operations room (ISS-1439): a member wrote
 * in it and no project's own thread recorded on the room's binding is it. A recorded thread is its
 * project's alone (ISS-1242), so the others' stay theirs.
 */
export async function recordedFor(room: RoomRow, thread: string): Promise<boolean> {
  const pair = await findBindingWithConnectionById(room.bindingId);
  const config = pair?.binding.config as RocketChatBindingConfig | null;
  return Object.values(config?.operations?.threads?.[room.rid] ?? {}).includes(thread);
}

export async function standingIn(room: RoomRow, thread: string): Promise<boolean> {
  if ((await threadMembers(room.id, thread)).length === 0) return false;
  return !(await recordedFor(room, thread));
}

/**
 * Why a shared operations room another project binds takes no post in `thread`: a project posts
 * there only in its own recorded thread (ISS-1242) or one it has standing in (`standingIn`), so the
 * others' threads stay theirs.
 */
export async function sharedThreadRefusal(
  projectId: string,
  room: RoomRow,
  thread: string,
  nothing = 'Nothing was posted.',
): Promise<Outcome<never>> {
  const own = await topLevelThreadOf(room, projectId, true);
  if (!own.ok) {
    return no(
      'SUPPORT_THREAD_UNKNOWN',
      '/thread',
      `${room.rid} is an operations room every project of the organization shares, one thread per project: its binding records no thread for this project, and no member wrote in thread ${thread}, so this project has no standing there. Name a thread a member wrote in as \`thread\`, or a project admin records this project's own as \`document.target.operations.threads["${room.rid}"]["<project slug>"]\` on binding ${room.bindingId}. Nothing was posted.`,
    );
  }
  return no(
    'SUPPORT_THREAD_UNKNOWN',
    '/thread',
    `thread ${thread} of ${room.rid} is another project's: ${room.rid} is an operations room every project of the organization shares, one thread per project, and this project's own there is ${own.value}. Name it as \`thread\`, name none, or name a thread a member wrote in. ${nothing}`,
  );
}

const isSharedOps = (room: RoomRow) => room.kind === 'operations' && room.scope === 'forge';

/**
 * The reach rule of a shared operations room another project binds, one for the post and both reads
 * (ISS-2149): the project's own recorded thread (`roomRecording`) or a thread it has standing in
 * (`standingIn`); another project's recorded thread is refused by name, never as unknown.
 * Null where this rule decides nothing and the ordinary lookup goes on.
 */
export async function sharedReach<T extends { room: RoomRow }>(
  projectId: string,
  followed: readonly T[],
  rid: string | undefined,
  thread: string,
  nothing: string,
): Promise<Outcome<T> | null> {
  const shared = followed.filter((f) => isSharedOps(f.room) && (!rid || f.room.rid === rid));
  for (const at of shared) if (await standingIn(at.room, thread)) return { ok: true, value: at };
  const named = rid ? shared[0] : undefined;
  const elsewhere = named ?? (await firstRecordingElsewhere(shared, thread));
  return elsewhere ? sharedThreadRefusal(projectId, elsewhere.room, thread, nothing) : null;
}

async function firstRecordingElsewhere<T extends { room: RoomRow }>(
  shared: readonly T[],
  thread: string,
): Promise<T | undefined> {
  for (const at of shared) if (await recordedFor(at.room, thread)) return at;
  return undefined;
}
