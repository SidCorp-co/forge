// A project posts in a shared operations room only in its own recorded thread or one it has standing in (ISS-1242, ISS-1439).

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { findBindingWithConnectionById } from '../integrations/index.js';
import type { RocketChatBindingConfig } from '../integrations/rocketchat/index.js';
import { no, type Outcome } from './outcome.js';
import { type RoomRow, threadMembers } from './store.js';
import { projectThreadOfRoom, topLevelThreadOf } from './thread.js';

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
 * Whether a message of `thread` was placed on `projectId` (ISS-2227): the receiver's placement, kept as
 * the message's `voiced.projects`, on any record of the chat room. A project placed as the one that
 * owes a message reads that message, the thread it is in, and what placed it: the access follows the
 * placement, or the placed master got SUPPORT_THREAD_UNKNOWN on a thread the room recorded for another
 * project and nobody answered the owner.
 */
export async function placedOn(room: RoomRow, thread: string, projectId: string): Promise<boolean> {
  const found = (await db.execute(sql`
    SELECT 1 FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
     WHERE r.rid = ${room.rid} AND a.thread = ${thread} AND a.kind = 'message_in'
       AND jsonb_exists(COALESCE(a.output->'voiced'->'projects', '[]'::jsonb), ${projectId})
     LIMIT 1`)) as unknown as unknown[];
  return found.length > 0;
}

/**
 * The conversation a message of `thread` placed on `projectId` is recorded in (ISS-2232): the placed
 * message lives under the record of the room's other project, so a post's own-record thread lookup
 * finds none and the placed master was refused SUPPORT_THREAD_UNKNOWN. Placement and post agree.
 */
export async function placedConversation(
  room: RoomRow,
  thread: string,
  projectId: string,
): Promise<string | null> {
  const found = (await db.execute(sql`
    SELECT a.conversation_id FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
     WHERE r.rid = ${room.rid} AND a.thread = ${thread} AND a.kind = 'message_in'
       AND a.conversation_id IS NOT NULL
       AND jsonb_exists(COALESCE(a.output->'voiced'->'projects', '[]'::jsonb), ${projectId})
     ORDER BY a.created_at ASC LIMIT 1`)) as unknown as { conversation_id: string }[];
  return found[0]?.conversation_id ?? null;
}

/**
 * Whether `projectId`'s master can read `thread` of `room` (what the receiver is shown per candidate
 * project): any room that is no shared operations room, the project's own recorded thread, a thread a
 * member wrote in that no project records, or a thread a message of is placed on it (`placedOn`).
 */
export async function projectReadsThread(
  room: RoomRow,
  thread: string,
  projectId: string,
): Promise<boolean> {
  if (!isSharedOps(room)) return true;
  if ((await projectThreadOfRoom(room, projectId)) === thread) return true;
  if (await standingIn(room, thread)) return true;
  return placedOn(room, thread, projectId);
}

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

export async function sharedReach<T extends { room: RoomRow }>(
  projectId: string,
  followed: readonly T[],
  rid: string | undefined,
  thread: string,
  nothing: string,
): Promise<Outcome<T> | null> {
  const shared = followed.filter((f) => isSharedOps(f.room) && (!rid || f.room.rid === rid));
  for (const at of shared) if (await standingIn(at.room, thread)) return { ok: true, value: at };
  // a message of the thread placed on this project: it owes it, so it reads it (ISS-2227)
  for (const at of shared) if (await placedOn(at.room, thread, projectId)) return { ok: true, value: at };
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
