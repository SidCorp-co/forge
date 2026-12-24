// One thread of a support group: the conversation it is recorded in, and the one way a line is
// posted into it — through the Rocket.Chat outbound door, scrubbed of the bot's token and of every
// credential the room's tools hold, then recorded as the room's own row (REQ-75 BC-17, BC-18).

import { scrubLogText } from '@forge/observability';
import { and, eq } from 'drizzle-orm';
import { noteAppliedLessons } from '../assistant/index.js';
import {
  appendMessages,
  type ConversationRow,
  derivedScope,
  findConversation,
  openConversation,
  widenConversationScope,
} from '../conversations/index.js';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { findBindingWithConnectionById } from '../integrations/index.js';
import {
  FIXED_REPLY_CONSTANT,
  namespaceFromServerUrl,
  type ReplySendProof,
  type RocketChatAttachment,
  type RocketChatBindingConfig,
  type RocketChatRestAuth,
  resolveRoomPostAuth,
  sendFixedReply,
} from '../integrations/rocketchat/index.js';
import { supportApiSecretsOf } from '../integrations/support-api/index.js';
import { findProjectSlugs } from '../projects/index.js';
import { no, type Outcome } from './outcome.js';
import { ownerSecretsOf } from './owner-credential.js';
import { supportVenueId } from './rules.js';
import type { RoomRow } from './store.js';
import { threadConversation } from './thread-conversation.js';

/** The bot's credential for a room's connection, and the namespace its venues are keyed under. */
export async function roomAuth(
  room: RoomRow,
): Promise<{ auth: RocketChatRestAuth; namespace: string }> {
  const auth = await resolveRoomPostAuth(room.connectionId, { roomId: room.id });
  if (!auth) {
    throw new Error(
      `support: room ${room.rid}'s Rocket.Chat connection ${room.connectionId} holds no usable bot credential`,
    );
  }
  const namespace = namespaceFromServerUrl(auth.serverUrl);
  if (!namespace) {
    throw new Error(`support: ${auth.serverUrl} cannot be read as a Rocket.Chat server identity`);
  }
  return { auth, namespace };
}

/**
 * A thread's conversation for the room's project. A group two projects' bindings share (ISS-933) is
 * ONE thread on the chat server and is stored once (ISS-2109 D5): the standing conversation of its
 * venue is every sharing project's record, widened to name the project, so a shared room's message
 * is one row and one tree (`recordInbound` keeps only the other binding's action). A project that
 * already holds its own qualified record from before keeps it, so its thread does not split.
 */
export async function threadConversationOf(
  room: RoomRow,
  namespace: string,
  thread: string,
): Promise<ConversationRow> {
  const venue = supportVenueId(namespace, room.rid, thread);
  const own = await findConversation('rocketchat', `${venue} ${room.projectId}`);
  if (own) return own;
  const standing = await findConversation('rocketchat', venue);
  if (standing) {
    if (!(await derivedScope(standing.id)).includes(room.projectId)) {
      await widenConversationScope(standing.id, [room.projectId]);
    }
    return standing;
  }
  return openConversation({
    adapter: 'rocketchat',
    externalId: venue,
    shape: 'group',
    projectId: room.projectId,
    title: 'Support thread',
  });
}

/**
 * The conversation of a thread the session may act in: one a member wrote in, or a notice thread
 * Forge opened to hand it a task (a question- or owed- thread), opened now where it has none, so the
 * session can close it with support.silent or raise from it with support.technical (ISS-1347). Null
 * for any other thread.
 */
export async function actingThread(room: RoomRow, thread: string): Promise<string | null> {
  const known = await threadConversation(room.id, thread);
  if (known) return known;
  const [notice] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'core'),
        eq(supportActions.externalId, thread),
      ),
    )
    .limit(1);
  if (!notice) return null;
  const { namespace } = await roomAuth(room);
  return (await threadConversationOf(room, namespace, thread)).id;
}

/** Every value a line posted in this room must never carry: each of its support APIs' credentials. */
export async function roomSecrets(room: RoomRow): Promise<string[]> {
  const [apis, owner] = await Promise.all([
    supportApiSecretsOf(room.projectId).catch(() => []),
    // the owner's credential a room acts with (ISS-1013) is scrubbed out of every line too
    ownerSecretsOf(room.projectId).catch(() => []),
  ]);
  return [...apis, ...owner];
}

/** Text with every secret the room holds, and every pattern the scrubber knows, taken out. */
export async function scrubbedForRoom(room: RoomRow, text: string, extra: readonly string[] = []) {
  const { auth } = await roomAuth(room);
  return scrubLogText(text, [auth.authToken, ...(await roomSecrets(room)), ...extra]);
}

/**
 * Post one line into a thread and record it on the thread's conversation as the room's own row.
 * `proof` is the screen's for a line the session wrote, minted over text the caller already scrubbed
 * (`scrubbedForRoom`); a line core wrote posts under the constant and is scrubbed here, since it may
 * carry a member's or a tool's words.
 */
export async function postInThread(input: {
  room: RoomRow;
  thread: string;
  text: string;
  proof?: ReplySendProof;
  attachments?: readonly RocketChatAttachment[];
  /** A master's words in a voiced room: carried as written, never scrubbed (ISS-1885). */
  verbatim?: true;
}): Promise<{ messageId: string | null; conversationId: string; text: string }> {
  const { auth, namespace } = await roomAuth(input.room);
  const conversation = await threadConversationOf(input.room, namespace, input.thread);
  const text =
    input.proof || input.verbatim ? input.text : await scrubbedForRoom(input.room, input.text);
  const { messageId } = await sendFixedReply(
    {
      kind: 'rest',
      auth,
      rid: input.room.rid,
      tmid: input.thread,
      ...(input.attachments ? { attachments: input.attachments } : {}),
      ...(input.verbatim ? { verbatim: true as const } : {}),
    },
    text,
    input.proof ?? FIXED_REPLY_CONSTANT,
  );
  const written = await appendMessages({
    conversationId: conversation.id,
    messages: [
      {
        role: 'assistant',
        content: text,
        authorUserId: input.room.principalUserId,
        externalId: messageId,
        deliveryProof: {
          messageId,
          door: input.proof
            ? input.room.kind === 'operations'
              ? 'operations-reply'
              : 'support-reply'
            : 'code-authored',
        },
      },
    ],
  });
  // the session's line keeps its `Lessons applied:` as a chat answer does (REQ-50 BC-4)
  await noteAppliedLessons(input.room.projectId, written);
  return { messageId, conversationId: conversation.id, text };
}

/** Record an action as a `system` line of the thread's conversation, so Forge shows it in place. */
export async function noteInThread(conversationId: string, line: string): Promise<void> {
  await appendMessages({
    conversationId,
    messages: [{ role: 'system', content: line }],
  });
}

/** The venue the channel's top-level posts are recorded under. */
export const TOP_LEVEL = 'top';

/**
 * A project's own thread in an operations room (ISS-934), as the room's binding records it in
 * `operations.threads[rid][slug]`: the room's home project's by default, or `projectId`'s where the
 * room is one every project of the organization shares (`scope: forge`, ISS-1242); null for any
 * other room, or where none is recorded.
 */
export async function projectThreadOfRoom(
  room: RoomRow,
  projectId: string = room.projectId,
): Promise<string | null> {
  if (room.kind !== 'operations') return null;
  if (projectId !== room.projectId && room.scope !== 'forge') return null;
  const slug = (await findProjectSlugs([projectId])).get(projectId);
  if (!slug) return null;
  const pair = await findBindingWithConnectionById(room.bindingId);
  if (!pair?.binding.active) return null;
  const config = pair.binding.config as RocketChatBindingConfig | null;
  return config?.operations?.threads?.[room.rid]?.[slug] ?? null;
}

/**
 * The project each recorded thread of an operations room is, by thread id: the inverse of the
 * binding's `operations.threads[rid]` (slug to thread). Empty for any other room or an inactive binding.
 */
export async function projectsOfRecordedThreads(room: RoomRow): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [thread, slugs] of await projectSlugsOfRecordedThreads(room)) {
    const last = slugs[slugs.length - 1];
    if (last) out.set(thread, last);
  }
  return out;
}

/**
 * Every project each recorded thread of an operations room is, by thread id: several projects may record one
 * thread (adminhub-api and adminhub-fe share H5YtqRJbscQFayKxD), and `projectsOfRecordedThreads` keeps one.
 */
export async function projectSlugsOfRecordedThreads(room: RoomRow): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (room.kind !== 'operations') return out;
  const pair = await findBindingWithConnectionById(room.bindingId);
  if (!pair?.binding.active) return out;
  const config = pair.binding.config as RocketChatBindingConfig | null;
  for (const [slug, thread] of Object.entries(config?.operations?.threads?.[room.rid] ?? {})) {
    if (typeof thread === 'string') out.set(thread, [...(out.get(thread) ?? []), slug]);
  }
  return out;
}

/**
 * Where a line bound for a room's top level lands (ISS-933, ISS-934): an operations room recording
 * the project's own thread takes it there; one every project of the organization shares (`forge`
 * scope) and recording none takes it nowhere, refused by name with the binding key that records it;
 * any other room at its top level (null).
 */
export async function topLevelThreadOf(
  room: RoomRow,
  projectId: string = room.projectId,
  /** Whether the caller's door takes a thread named by the caller: only a master's post does (ISS-1439). */
  namesThread = false,
): Promise<Outcome<string | null>> {
  const thread = await projectThreadOfRoom(room, projectId);
  if (thread) return { ok: true, value: thread };
  if (room.kind !== 'operations' || room.scope !== 'forge') return { ok: true, value: null };
  const slug = (await findProjectSlugs([projectId])).get(projectId) ?? projectId;
  const naming = namesThread
    ? "Name the project's thread in `thread` to post there now, one its members wrote in; a project admin records it"
    : 'A project admin records it';
  return no(
    'SUPPORT_PROJECT_THREAD_UNRECORDED',
    '/thread',
    `${room.rid} is an operations room every project of the organization shares, one thread per project, and its binding records no thread for ${slug}, so the post would land at its top level. ${naming} as \`document.target.operations.threads["${room.rid}"]["${slug}"]\` on binding ${room.bindingId} (PUT /api/projects/${room.projectId}/bindings/${room.bindingId} with { baseRevision, document }). Nothing was posted.`,
  );
}

/**
 * Post one line for a room's top level (REQ-75 r6 BC-39), screened by the caller: where
 * {@link topLevelThreadOf} says, so a shared operations room takes it only in the project's own
 * thread. `thread` is that thread, or null for the top level itself. Resolve `to` first where the
 * caller claims something before posting, so a refusal leaves nothing claimed.
 */
export async function postForTopLevel(input: {
  room: RoomRow;
  text: string;
  proof: ReplySendProof;
  to?: string | null;
}): Promise<Outcome<{ messageId: string | null; conversationId: string; thread: string | null }>> {
  let thread = input.to;
  if (thread === undefined) {
    const where = await topLevelThreadOf(input.room);
    if (!where.ok) return where;
    thread = where.value;
  }
  if (thread) {
    const posted = await postInThread({
      room: input.room,
      thread,
      text: input.text,
      proof: input.proof,
    });
    return { ok: true, value: { ...posted, thread } };
  }
  const posted = await postTopLevel(input);
  return { ok: true, value: { ...posted, thread: null } };
}

/**
 * Post one line at the channel's top level, outside any thread (REQ-75 r6 BC-39), reached through
 * {@link postForTopLevel}, and by `account-limit.ts` for the one line an account-wide provider limit
 * says in the shared operations room (ISS-1687). Recorded on the channel's top-level conversation.
 */
export async function postTopLevel(input: {
  room: RoomRow;
  text: string;
  proof: ReplySendProof;
  verbatim?: true;
}): Promise<{ messageId: string | null; conversationId: string }> {
  const { auth, namespace } = await roomAuth(input.room);
  const conversation = await threadConversationOf(input.room, namespace, TOP_LEVEL);
  const { messageId } = await sendFixedReply(
    {
      kind: 'rest',
      auth,
      rid: input.room.rid,
      ...(input.verbatim ? { verbatim: true as const } : {}),
    },
    input.text,
    input.proof,
  );
  const written = await appendMessages({
    conversationId: conversation.id,
    messages: [
      {
        role: 'assistant',
        content: input.text,
        authorUserId: input.room.principalUserId,
        externalId: messageId,
        deliveryProof: { messageId, door: 'support-reply' },
      },
    ],
  });
  await noteAppliedLessons(input.room.projectId, written);
  return { messageId, conversationId: conversation.id };
}
