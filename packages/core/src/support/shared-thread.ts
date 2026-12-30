import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { heldBindingWithConnection } from '../integrations/index.js';
import type { RocketChatBindingConfig } from '../integrations/rocketchat/index.js';
import { openIssueIds, reasonedDecisionsOn } from '../issues/index.js';
import { citedChatIds } from '../lib/chat-ids.js';
import { rootOf } from './master-post-root.js';
import { no, type Outcome } from './outcome.js';
import type { Postable } from './post-reach.js';
import { type RoomRow, threadMembers } from './store.js';
import { projectThreadOfRoom, topLevelThreadOf } from './thread.js';
import { threadConversation } from './thread-conversation.js';

export async function recordersOf(room: RoomRow, thread: string): Promise<string[]> {
  const pair = await heldBindingWithConnection(room.bindingId);
  const config = pair?.binding.config as RocketChatBindingConfig | null;
  const threads = config?.operations?.threads?.[room.rid] ?? {};
  return Object.entries(threads)
    .filter(([, t]) => t === thread)
    .map(([slug]) => slug);
}

export async function recordedFor(room: RoomRow, thread: string): Promise<boolean> {
  return (await recordersOf(room, thread)).length > 0;
}

export async function standingIn(room: RoomRow, thread: string): Promise<boolean> {
  if ((await threadMembers(room.id, thread)).length === 0) return false;
  return !(await recordedFor(room, thread));
}

const placedOnProject = (projectId: string) => sql`(
  jsonb_exists(COALESCE(a.output->'voiced'->'projects', '[]'::jsonb), ${projectId})
  OR EXISTS (SELECT 1 FROM conversation_placements cp
     JOIN conversation_messages cm ON cm.id = cp.message_id AND cm.role = 'user'
     JOIN conversation_nodes cn ON cn.id = cp.node_id AND cn.state NOT IN ('closed', 'dropped')
    WHERE cm.conversation_id = a.conversation_id AND cm.external_id = a.external_id
      AND cn.project_id = ${projectId}::uuid))`;

export async function placedOn(room: RoomRow, thread: string, projectId: string): Promise<boolean> {
  const found = (await db.execute(sql`
    SELECT 1 FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
     WHERE r.rid = ${room.rid} AND a.thread = ${thread} AND a.kind = 'message_in'
       AND ${placedOnProject(projectId)}
     LIMIT 1`)) as unknown as unknown[];
  return found.length > 0;
}

export async function placedConversation(
  room: RoomRow,
  thread: string,
  projectId: string,
): Promise<string | null> {
  const found = (await db.execute(sql`
    SELECT a.conversation_id FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
     WHERE r.rid = ${room.rid} AND a.thread = ${thread} AND a.kind = 'message_in'
       AND a.conversation_id IS NOT NULL
       AND ${placedOnProject(projectId)}
     ORDER BY a.created_at ASC LIMIT 1`)) as unknown as { conversation_id: string }[];
  return found[0]?.conversation_id ?? null;
}

/** A thread an open promise of this project, or a hold on one of its open issues, cites (ISS-2251): it reads it. */
export async function citedByOwnRecord(
  room: RoomRow,
  thread: string,
  projectId: string,
): Promise<boolean> {
  const promised = (await db.execute(sql`
    SELECT 1 FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
     WHERE r.rid = ${room.rid} AND a.thread = ${thread} AND a.tool = 'master_promise'
       AND COALESCE(a.input->>'for', a.project_id::text) = ${projectId}
       AND a.output->'released' IS NULL
       AND NOT EXISTS (SELECT 1 FROM support_actions c WHERE c.tool = 'master_post'
         AND c.external_id IS NOT NULL AND c.input->>'closes' = a.id::text)
     LIMIT 1`)) as unknown as unknown[];
  if (promised.length > 0) return true;
  const issues = await openIssueIds(projectId);
  const cited = new Set(
    (await reasonedDecisionsOn(issues)).flatMap((d) =>
      citedChatIds([d.decision ?? '', d.why, d.condition ?? ''].join('\n')),
    ),
  );
  if (cited.size === 0) return false;
  if (cited.has(thread)) return true;
  const held = (await db.execute(sql`
    SELECT 1 FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
     WHERE r.rid = ${room.rid} AND a.thread = ${thread}
       AND a.external_id IN (${sql.join(
         [...cited].map((id) => sql`${id}`),
         sql`, `,
       )})
     LIMIT 1`)) as unknown as unknown[];
  return held.length > 0;
}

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

function recordAdvice(room: RoomRow): string {
  return `a project admin records this project's own as \`document.target.operations.threads["${room.rid}"]["<project slug>"]\` on binding ${room.bindingId}`;
}

export async function sharedThreadRefusal(
  projectId: string,
  room: RoomRow,
  thread: string,
  nothing = 'Nothing was posted.',
  reads = false,
): Promise<Outcome<never>> {
  const whose = (await recordersOf(room, thread)).join(' and ') || 'another project';
  const cites = reads
    ? ', or a thread an open promise of this project or a hold on one of its open issues cites by a message id'
    : '';
  const own = await topLevelThreadOf(room, projectId, true);
  const shared = `${room.rid} is an operations room every project of the organization shares, one thread per project`;
  if (!own.ok) {
    return no(
      'SUPPORT_THREAD_UNKNOWN',
      '/thread',
      `thread ${thread} of ${room.rid} is another project's (${whose}'s): ${shared}, and its binding records no thread for this project. Name a thread a member wrote in that no project records as \`thread\`${cites}, or ${recordAdvice(room)}. ${nothing}`,
    );
  }
  return no(
    'SUPPORT_THREAD_UNKNOWN',
    '/thread',
    `thread ${thread} of ${room.rid} is another project's (${whose}'s): ${shared}, and this project's own there is ${own.value}. Name it as \`thread\`, name none, or name a thread a member wrote in${cites}. ${nothing}`,
  );
}

async function unrecordedThreadRefusal(
  projectId: string,
  at: { room: RoomRow },
  thread: string,
  nothing: string,
): Promise<Outcome<never>> {
  const { room } = at;
  const own = await topLevelThreadOf(room, projectId, true);
  const ownSays = own.ok
    ? `this project's own there is ${own.value}: name it as \`thread\`, or name none`
    : `its binding records no thread for this project: ${recordAdvice(room)}`;
  const recorded = await threadConversation(room.id, thread);
  const root = recorded ? null : await rootOf([at as Postable], thread);
  if (root?.kind === 'reply') {
    return no(
      'SUPPORT_THREAD_UNKNOWN',
      '/thread',
      `${thread} is a reply in thread ${root.tmid} of ${room.rid}, not a thread's first message: name ${root.tmid} as \`thread\`. ${nothing}`,
    );
  }
  if (root?.kind === 'unknown') {
    return no(
      'SUPPORT_THREAD_UNKNOWN',
      '/thread',
      `neither this project's record nor the chat server holds a thread ${thread} in ${room.rid}; ${ownSays}. ${nothing}`,
    );
  }
  return no(
    'SUPPORT_THREAD_UNKNOWN',
    '/thread',
    `thread ${thread} of ${room.rid} is no project's recorded thread and no member wrote in it, so this project has no standing there: ${room.rid} is an operations room every project of the organization shares, one thread per project, and ${ownSays}. ${nothing}`,
  );
}

const isSharedOps = (room: RoomRow) => room.kind === 'operations' && room.scope === 'forge';

export async function sharedReach<T extends { room: RoomRow }>(
  projectId: string,
  followed: readonly T[],
  rid: string | undefined,
  thread: string,
  nothing: string,
  reads = false,
): Promise<Outcome<T> | null> {
  const shared = followed.filter((f) => isSharedOps(f.room) && (!rid || f.room.rid === rid));
  for (const at of shared) if (await standingIn(at.room, thread)) return { ok: true, value: at };
  // a message of the thread placed on this project: it owes it, so it reads it (ISS-2227)
  for (const at of shared)
    if (await placedOn(at.room, thread, projectId)) return { ok: true, value: at };
  if (reads)
    for (const at of shared)
      if (await citedByOwnRecord(at.room, thread, projectId)) return { ok: true, value: at };
  const elsewhere = await firstRecordingElsewhere(shared, thread);
  if (elsewhere) return sharedThreadRefusal(projectId, elsewhere.room, thread, nothing, reads);
  const named = rid ? shared[0] : undefined;
  return named ? unrecordedThreadRefusal(projectId, named, thread, nothing) : null;
}

async function firstRecordingElsewhere<T extends { room: RoomRow }>(
  shared: readonly T[],
  thread: string,
): Promise<T | undefined> {
  for (const at of shared) if (await recordedFor(at.room, thread)) return at;
  return undefined;
}
