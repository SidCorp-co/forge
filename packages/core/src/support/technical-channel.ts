// A project's one technical channel (ISS-1243 item 13, owner 2026-11-15): every permission or
// approval a room agent needs, every technical finding and every ask of the owner is raised there,
// and nowhere else, so a work thread is told only the answer, once. By default it is
// the project's own thread of the operations room its organization shares (`scope: forge`; at
// SidCorp, Forge-Communicate, owner 2026-11-17, ISS-1271), opened on its first need and recorded on
// that room's binding (`project-thread.ts`). The owner's direct message with the bot is never the
// channel (ISS-1623, owner 2026-12-06): a project with no such thread is refused by name, never sent
// to a direct message. The project document's `technicalChannel` names it explicitly:
// `{ kind: "thread" }` for the shared room's thread, refused by name where the organization binds
// none; `{ kind: "dm", user? }` only where the organization binds no shared room, refused by name
// where it does. A channel that cannot be reached is refused by name, naming the key that fixes it;
// nothing falls back to the asker's thread or to a direct message.

import type { TechnicalChannel, TechnicalNeed } from '@forge/contracts/support-technical';
import {
  directRoomFor,
  FIXED_REPLY_CONSTANT,
  type ReplySendProof,
  sendFixedReply,
} from '../integrations/rocketchat/index.js';
import { readProjectDocument } from '../project-config/index.js';
import { findProjectSlugs, orgSiblingProjects, projectName } from '../projects/index.js';
import { venueThreadOf } from './decision-venue.js';
import { grantsOf, supportConfigOf } from './grants.js';
import { no, type Outcome, threadUnknown } from './outcome.js';
import { ownerUsername } from './owner-consent.js';
import {
  devRoomOf,
  namedWorkingRoom,
  projectThreadFor,
  sharedRoomOf,
  workingRoomOf,
} from './project-thread.js';
import { screenForThread } from './screen.js';
import { insertAction, type RoomRow } from './store.js';
import { heldRaise, readTechnicalTurn, type TechnicalTurn } from './technical-turn.js';
import {
  actingThread,
  postInThread,
  projectSlugsOfRecordedThreads,
  roomAuth,
  scrubbedForRoom,
} from './thread.js';
import { registerVenueAsks, venueItemsOf } from './venue-ask-record.js';

/** The tool a raised need is recorded under on the asker's thread. */
export const TECHNICAL = 'technical';

/** Where the project document names the channel, said the same way by every refusal. */
const KEY =
  'the project document\'s `technicalChannel` ({ kind: "thread", rid? } for its own thread of its working room, the shared operations room where it names no rid, or { kind: "dm", user } for a direct message where the organization binds none)';

export async function technicalChannelOf(
  projectId: string,
  path = '/need',
): Promise<Outcome<TechnicalChannel>> {
  const named = (await readProjectDocument(projectId))?.document.technicalChannel;
  const shared = await sharedRoomOf(projectId);
  if (named?.kind === 'dm' && shared) {
    return no(
      'SUPPORT_TECHNICAL_CHANNEL_DM_REFUSED',
      path,
      `this project names a direct message as its technical channel, and its organization shares the operations room ${shared.rid}, whose project thread is the channel; a direct message is never the channel beside it. Remove ${KEY} or name { kind: "thread" }. Nothing was raised.`,
    );
  }
  if (named?.kind === 'thread' && named.rid && !(await namedWorkingRoom(projectId))) {
    return no(
      'SUPPORT_TECHNICAL_CHANNEL_UNREACHABLE',
      path,
      `this project names ${named.rid} as its working room, and no operations room of its organization binds ${named.rid} now; bind it, or change the rid in ${KEY}. Nothing was raised, and nothing goes to another room instead.`,
    );
  }
  if (named) return { ok: true, value: named };
  if (shared || (await devRoomOf(projectId))) return { ok: true, value: { kind: 'thread' } };
  return no(
    'SUPPORT_TECHNICAL_CHANNEL_UNNAMED',
    path,
    `this project has no technical channel: its organization binds no operations room of scope forge to hold its thread, and nothing falls back to the owner's direct message. Bind one, or name a direct message in ${KEY}. Nothing was raised.`,
  );
}

/**
 * The channel the project has set up on Forge, or null where it has none (ISS-1531): the one its
 * document names, else its thread of the shared operations room. A notice core writes on its own
 * (`last-resort.ts`) reads this and says nothing where it is null.
 */
export async function configuredChannelOf(projectId: string): Promise<TechnicalChannel | null> {
  const named = (await readProjectDocument(projectId))?.document.technicalChannel;
  if (named) return named;
  return (await workingRoomOf(projectId)) ? { kind: 'thread' } : null;
}

/**
 * Where a post went: the channel's kind, its room, the line's id, and for the shared room the
 * project's thread it went into (a direct message posts at its top level).
 */
export type Raised = Outcome<{
  channel: 'thread' | 'dm';
  rid: string;
  messageId: string | null;
  thread: string | null;
  /** Where the raise landed, in words the agent reports it by (ISS-1416): whose thread, or a DM. */
  landed?: string;
}>;

/** Where the project's channel is, resolved before a word is written: a thread, or a direct message. */
export type Destination =
  | { kind: 'thread'; room: RoomRow; thread: string; venue?: true }
  | { kind: 'dm'; rid: string; user: string };

export async function sharedThreadOf(
  projectId: string,
  path: string,
): Promise<Outcome<Destination>> {
  const shared = await workingRoomOf(projectId);
  if (!shared) {
    return no(
      'SUPPORT_TECHNICAL_CHANNEL_UNNAMED',
      path,
      `this project's technical channel is its own thread of the operations room its organization shares, and its organization binds no operations room of scope forge; bind one, or name a direct message in ${KEY}. Nothing was raised.`,
    );
  }
  const at = await projectThreadFor(shared, projectId);
  if (!at.ok) {
    return no(
      'SUPPORT_TECHNICAL_CHANNEL_UNREACHABLE',
      path,
      `this project's own thread of ${shared.rid}, its working room, could not be opened (${at.why}), so nothing was raised; try again.`,
    );
  }
  return { ok: true, value: { kind: 'thread', room: shared, thread: at.thread } };
}

async function directOf(
  room: RoomRow,
  channel: { user?: string | undefined },
  path: string,
): Promise<Outcome<Destination>> {
  const user = channel.user ?? grantsOf(await supportConfigOf(room)).owner ?? null;
  if (!user) {
    return no(
      'SUPPORT_TECHNICAL_CHANNEL_UNNAMED',
      path,
      `this project's technical channel is a direct message, and it names no person while this room's binding names no owner (its grant's \`owner\`): name one in ${KEY}. Nothing was raised.`,
    );
  }
  const { auth } = await roomAuth(room);
  const direct = await directRoomFor(auth, user);
  if (!direct.ok) {
    return no(
      'SUPPORT_TECHNICAL_CHANNEL_UNREACHABLE',
      path,
      `${direct.reason}, so nothing was raised in the technical channel; name another person or the shared thread in ${KEY}.`,
    );
  }
  return { ok: true, value: { kind: 'dm', rid: direct.rid, user } };
}

/**
 * The project's channel for `room`, or the refusal naming the key that fixes it at `path`. A post
 * asking a person for a decision (`decision`) goes to the project's decision thread, where it names
 * one, in place of a direct message (ISS-2112 c5).
 */
export async function destinationOf(
  room: RoomRow,
  path: string,
  projectId: string = room.projectId,
  decision = false,
): Promise<Outcome<Destination>> {
  const channel = await technicalChannelOf(projectId, path);
  if (!channel.ok) return channel;
  if (channel.value.kind === 'thread') return sharedThreadOf(projectId, path);
  return (
    (decision && (await venueThreadOf(projectId, path))) || directOf(room, channel.value, path)
  );
}

/**
 * The project `thread` is the own thread of, in the shared operations room `room` (ISS-1469): the
 * project of `room`'s organization whose recorded thread it is, else `room`'s own project, so a
 * thread that is no project's own (a member's work thread, a notice thread) raises as the room's.
 */
export async function projectOfThread(room: RoomRow, thread: string): Promise<string> {
  return (await threadProjectsOf(room))(thread);
}

/** `projectOfThread` for every thread of `room`, from one read of its binding and its organization. */
export async function threadProjectsOf(room: RoomRow): Promise<(thread: string) => string> {
  if (room.kind !== 'operations' || room.scope !== 'forge') return () => room.projectId;
  const [siblings, recorded] = await Promise.all([
    orgSiblingProjects(room.projectId),
    projectSlugsOfRecordedThreads(room),
  ]);
  return (thread) => {
    const slugs = recorded.get(thread) ?? [];
    return siblings.find((s) => slugs.includes(s.slug))?.id ?? room.projectId;
  };
}

export async function postTo(
  room: RoomRow,
  to: Destination,
  text: string,
  proof?: ReplySendProof,
  projectId: string = room.projectId,
): Promise<Raised> {
  if (to.kind === 'thread') {
    const posted = await postInThread({
      room: to.room,
      thread: to.thread,
      text,
      ...(proof ? { proof } : {}),
    });
    return {
      ok: true,
      value: {
        channel: 'thread',
        rid: to.room.rid,
        messageId: posted.messageId,
        thread: to.thread,
      },
    };
  }
  const { auth } = await roomAuth(room);
  // a line the screen proved (an agent's) goes as it was proved; any other is scrubbed here
  const safe = proof ? text : await scrubbedForRoom(room, text);
  const { messageId } = await sendFixedReply(
    { kind: 'rest', projectId, auth, rid: to.rid },
    safe,
    proof ?? FIXED_REPLY_CONSTANT,
  );
  return { ok: true, value: { channel: 'dm', rid: to.rid, messageId, thread: null } };
}

/**
 * The line as the channel reads it (ISS-1299): in the project's own thread, the words alone, after a
 * mention where one is due, since the thread already names the project and a template lead ("X
 * asks:") reads as a form; in a direct message, the project's name first, so the owner knows which of
 * his projects speaks. The agent's words carry what is needed, in the reader's language.
 */
export function technicalLine(
  project: string | null,
  words: string,
  mention: string | null = null,
): string {
  return `${mention ? `@${mention} ` : ''}${project ? `${project} · ` : ''}${words}`;
}

/** The line for `room`'s project: named as its people know it, by its slug only where it has no name. */
export async function lineOf(
  room: RoomRow,
  channel: 'thread' | 'dm',
  words: string,
  mention: string | null = null,
  projectId: string = room.projectId,
): Promise<string> {
  if (channel === 'thread') return technicalLine(null, words, mention);
  const project =
    (await projectName(projectId)) ??
    (await findProjectSlugs([projectId])).get(projectId) ??
    projectId;
  return technicalLine(project, words, mention);
}

/**
 * The whole line a need is posted as, screened as a room post is (`screenForThread`), lead included,
 * so nothing reaches the channel that the screen did not read. Refused by name, recorded on
 * `thread`, nothing posted.
 */
export async function screenedTechnical(
  room: RoomRow,
  at: { conversationId: string | null; thread: string; tool: string },
  words: string,
  mention: string | null = null,
): Promise<Outcome<{ text: string }>> {
  const channel = await technicalChannelOf(room.projectId, '/action');
  if (!channel.ok) return channel;
  const line = await lineOf(room, channel.value.kind, words, mention);
  const admitted = await screenForThread(
    room,
    at.conversationId,
    at.thread,
    line,
    'operations-reply',
    at.tool,
  );
  return admitted.ok ? { ok: true, value: { text: admitted.value.text } } : admitted;
}

/**
 * Post `text` in the project's technical channel and nowhere else, or the refusal naming the key
 * that fixes it at `path`; nothing is recorded here, the caller records it on its own thread.
 */
export async function postTechnical(room: RoomRow, text: string, path: string): Promise<Raised> {
  const to = await destinationOf(room, path);
  return to.ok ? postTo(room, to.value, text) : to;
}

/** The channel's thread as it stands for a raise from `room`: its reader, and who spoke in it. */
async function turnAt(room: RoomRow, to: Destination): Promise<TechnicalTurn> {
  const key = to.kind === 'dm' ? to.user : grantsOf(await supportConfigOf(room)).owner;
  return readTechnicalTurn(
    room,
    to.kind === 'thread' ? { roomId: to.room.id, thread: to.thread } : null,
    { key: key ?? null, name: key ? await ownerUsername(room.projectId, key) : null },
  );
}

/**
 * Raise one need in the project's technical channel, from the thread it arose in: posted there
 * alone, recorded as a `routed` action of that thread naming where it went. The asker's thread is
 * posted nothing; the agent reacts to the asker's message and tells it the answer once, when it is in. An agent's raise first reads
 * the thread it posts into (ISS-1299): held while a person's message there within the turn is not the
 * one it answers, and refused where its words are not in his language; its words are posted only
 * once the whole line passed the screen. Core writes no line of its own here (ISS-2228): a refused
 * act is raised by the agent, in its own words.
 */
export async function raiseTechnical(
  room: RoomRow,
  input: {
    thread: string;
    need: TechnicalNeed;
    text: string;
    answers?: string | undefined;
    about?: { question: string } | { case: string } | undefined;
  },
): Promise<Raised> {
  // a notice thread Forge handed a task in raises from the same door (ISS-1347)
  const conversationId = await actingThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  // an agent's raise citing a project's own thread of the shared room is about that project (ISS-1469)
  const projectId = await projectOfThread(room, input.thread);
  const to = await destinationOf(room, '/need', projectId, input.need !== 'finding');
  if (!to.ok) return to;
  const at = { conversationId, thread: input.thread, tool: TECHNICAL };
  const turn = await turnAt(room, to.value);
  const sameRoom = to.value.kind === 'thread' && to.value.room.id === room.id;
  const unread = heldRaise(turn, input.answers, sameRoom);
  if (unread) return unread;
  const line = await screenForThread(
    room,
    conversationId,
    input.thread,
    await lineOf(room, to.value.kind, input.text, null, projectId),
    'operations-reply',
    at.tool,
  );
  if (!line.ok) return line;
  const text = line.value.text;
  const proof = line.value.proof;
  const out = await postTo(room, to.value, text, proof, projectId);
  if (!out.ok) return out;
  if (to.value.kind === 'thread' && to.value.venue && input.about) {
    const item =
      'question' in input.about ? `question:${input.about.question}` : `case:${input.about.case}`;
    await registerVenueAsks(
      to.value.room,
      to.value.thread,
      out.value.messageId,
      venueItemsOf([item]),
    );
  }
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread: input.thread,
    kind: 'routed',
    actorKind: 'session',
    tool: TECHNICAL,
    input,
    output: { route: TECHNICAL, ...out.value },
    externalId: out.value.messageId,
  });
  // FB-824: a raise said landed in AdminHub API's thread had landed in another project's
  const name = (await projectName(projectId)) ?? 'this project';
  const landed =
    out.value.channel === 'thread'
      ? `${name}'s own thread of ${out.value.rid}`
      : `a direct message to ${name}'s owner`;
  return { ok: true, value: { ...out.value, landed } };
}
