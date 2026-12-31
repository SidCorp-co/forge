// The project's master posts in any room its project binds (ISS-862, ISS-871, ISS-943): a support
// room, a channel agent's group or an operations room, in a named thread, or in the report thread of
// a room the team reads (ISS-1224, `report-thread.ts`), as that room's bot. Core writes none of the words (agent-is-the-voice): it
// picks the room, screens the text for the room's readers, posts it and records who posted.
// The door is core's, not a chat plugin's on the master's box: one post, made with the bot credential
// core already holds for the room, screened by the room's rules and recorded as the master's in the
// room's own record, which the channel agent and the daily review read. A plugin posting straight to
// the chat server would hold the bot's credential on a box, skip the screen and leave no record.
//
// A room the product's users read takes none of a master's words, in any thread (owner 2026-11-25,
// ISS-1467): a master hands its bot facts (`master-tell.ts`) and the bot says them. An operations room every project of the organization shares takes a
// post naming no thread only in the project's own thread its binding records (ISS-934). No post of
// a master lands at a room's top level (ISS-1224, owner 2026-11-12): one naming no thread goes in the
// room's report thread, and where none can be opened it is refused by name. A project a channel agent's binding names in `agent.projects`
// posts into that agent's rooms as well, since the group cannot be bound to it a second time (ISS-1230),
// and every project of the organization posts in its own recorded thread of an operations room another
// project binds for all of them (`scope: forge`), and only there (ISS-1242).
// A master carries no file: it names its uploads in master-tells (ISS-1568).
// A master edits or deletes its own post within a window (ISS-1238, `master-post-edit.ts`).

import type { SupportMasterPostRequest } from '@forge/contracts/support-channel';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { askableQuestion } from '../questions/index.js';
import { matterKey, matterToldRefusal } from './master-post-matter.js';
import {
  memberThreadRefusal,
  noFileRefusal,
  notAReportRefusal,
  questionThreadRefusal,
  questionWayOn,
  ridsOf,
  usersRoomRefusal,
  usersThreadRefusal,
  whyUnbound,
} from './master-post-refusals.js';
import { rootOf } from './master-post-root.js';
import { askNotInVoicedThreadRefusal, promiseNotVoicedRefusal } from './master-promise.js';
import { reportRefusal } from './master-report.js';
import { askedNote, asksRefusal, resendRefusal } from './master-voice-asked.js';
import { isVoiced, openVoicedThread, postInVoicedThread } from './master-voice-post.js';
import { placedAs, postInOneVoice } from './one-voice.js';
import { no, type Outcome } from './outcome.js';
import { noContentRefusal } from './post-content.js';
import { isShared, masterReach, type Postable } from './post-reach.js';
import { settledOnto, settleQuestion } from './question-settle.js';
import { roomHandedQuestion } from './question-task.js';
import { postClaimRefusal } from './released-claim.js';
import { reportThreadFor } from './report-thread.js';
import { isQuestionThread } from './rules.js';
import { type SessionDoor, screenForThread } from './screen.js';
import { placedConversation, sharedReach } from './shared-thread.js';
import { insertAction, type RoomRow, roomsOfProject } from './store.js';
import {
  postInThread,
  projectThreadOfRoom,
  scrubbedForRoom,
  TOP_LEVEL,
  topLevelThreadOf,
} from './thread.js';
import { memberWroteIn, threadConversation } from './thread-conversation.js';

/** The tool a master's post is recorded under; its edit and delete read it back (ISS-1238). */
export const TOOL = 'master_post';

export type Actor = { userId: string; projectId: string };
type Posted = Outcome<{
  rid: string;
  messageId: string | null;
  thread?: string;
  /** Whose answer the post replaced in place, so one voice stands in the thread (ISS-1243). */
  replaced?: 'agent' | 'master';
  /** The id of the promise this post recorded (ISS-1885): what a later post names in `closes`. */
  promise?: string;
  /** What the post's answer says beside it where core took less than the post asked (ISS-1985). */
  note?: string;
  /** Where the question the post `settles` stands: answered by it, answered before, or kept for his account (ISS-2229). */
  settled?: 'answered' | 'already' | 'kept';
  incidents?: string[];
  updated?: true; // a report updated its own earlier post in place (ISS-1417)
  landedIn?: 'project-thread' | 'report-thread'; // where a post bound for a top level went (ISS-1433)
}>;

/** The project a post was made for, recorded where the room is another project's (ISS-1230). */
const forOf = (actor: Actor, room: RoomRow) =>
  room.projectId === actor.projectId ? {} : { for: actor.projectId };

const doorOf = (p: Postable): SessionDoor => (p.team ? 'operations-reply' : 'support-reply');

/** The refusal for a named room no binding of the project answers now: one it never bound, or one switched off. */
export async function roomRefusal(
  projectId: string,
  rid: string,
  rooms: readonly Postable[],
  nothing = 'Nothing was posted.',
): Promise<Outcome<never>> {
  const held = (await roomsOfProject(projectId)).find((r) => r.rid === rid);
  if (held) {
    return no(
      'SUPPORT_ROOM_SWITCHED_OFF',
      '/rid',
      `${rid} was bound to this project, but ${await whyUnbound(held)}. ${nothing}`,
    );
  }
  return no(
    'SUPPORT_ROOM_UNKNOWN',
    '/rid',
    `${rid} is no room a binding of this project names, nor one whose binding names this project in agent.projects, nor an operations room its organization shares${rooms.length ? `; its rooms are ${ridsOf(rooms)}` : ''}. ${nothing}`,
  );
}

/** The room a top-level post names, or the project's one team room; a room the users read takes none. */
function topLevelRoomOf(rooms: readonly Postable[], rid: string | undefined): Outcome<Postable> {
  const team = rooms.filter((r) => r.team);
  const named = rid ? rooms.find((r) => r.room.rid === rid) : undefined;
  if (named) return named.team ? { ok: true, value: named } : usersRoomRefusal([named], team);
  if (team.length === 1 && team[0]) return { ok: true, value: team[0] };
  if (team.length > 1) {
    return no(
      'SUPPORT_ROOM_AMBIGUOUS',
      '/rid',
      `this project binds ${team.length} rooms the team reads (${ridsOf(team)}): name one with \`rid\`. Nothing was posted.`,
    );
  }
  if (rooms.length > 0) return usersRoomRefusal(rooms, team);
  return no(
    'SUPPORT_ROOM_UNKNOWN',
    '',
    'this project binds no Rocket.Chat room (a support room, a channel agent group or an operations room), so there is nowhere to post. Nothing was posted.',
  );
}

/** Where a thread was found: its room, and the conversation its record is on where it has one. */
export interface Placed {
  at: Postable;
  conversationId: string | null;
}

/**
 * The room of the named ones a thread is in, by the project's record and then by the chat server.
 * `nothing` ends each refusal: what the caller did not do (a post, or a route's save).
 */
// ISS-2397 c16 (FB-1860): the refused master read no way on, and posted in its own room instead
const ANOTHER_ROOMS_WAY =
  "Where the result is another project's to post, hand it to that project's master (POST /api/projects/<your project>/channel/handoffs, `to` its uuid from GET /api/projects/<your project>/ecosystems) and post it nowhere yourself.";

export async function roomOfThread(
  rooms: readonly Postable[],
  rid: string | undefined,
  thread: string,
  nothing = 'Nothing was posted.',
  placedFor?: string,
): Promise<Outcome<Placed>> {
  const named = rid ? rooms.filter((r) => r.room.rid === rid) : rooms;
  for (const at of named) {
    // a thread whose message the receiver placed on the caller is the caller's to post in (ISS-2232)
    const conversationId =
      (await threadConversation(at.room.id, thread)) ??
      (placedFor ? await placedConversation(at.room, thread, placedFor) : null);
    if (conversationId) return { ok: true, value: { at, conversationId } };
  }
  // a parked question's thread is core's note in the room's record, no chat thread (ISS-1977)
  const handed = await roomHandedQuestion(named, thread);
  if (handed) return { ok: true, value: { at: handed, conversationId: null } };
  const where = rid ?? (ridsOf(named) || 'any room of this project');
  const root = await rootOf(named, thread);
  if (root.kind === 'reply') {
    return no(
      'SUPPORT_THREAD_UNKNOWN',
      '/thread',
      `${thread} is a reply in thread ${root.tmid}, not a thread's first message: name ${root.tmid} as \`thread\`. ${nothing}`,
    );
  }
  if (root.kind === 'root') {
    const at = named.find((r) => r.room.rid === root.rid);
    if (at) return { ok: true, value: { at, conversationId: null } };
    return no(
      'SUPPORT_THREAD_OF_ANOTHER_ROOM',
      '/thread',
      `thread ${thread} is in room ${root.rid}, not in ${where}${rid ? '' : ', the rooms this project binds'}. ${nothing} ${ANOTHER_ROOMS_WAY}`,
    );
  }
  for (const other of rooms) {
    if (named.includes(other)) continue;
    if (await threadConversation(other.room.id, thread)) {
      return no(
        'SUPPORT_THREAD_OF_ANOTHER_ROOM',
        '/thread',
        `thread ${thread} is in room ${other.room.rid}, not in ${where}. ${nothing} ${ANOTHER_ROOMS_WAY}`,
      );
    }
  }
  return no(
    'SUPPORT_THREAD_UNKNOWN',
    '/thread',
    `neither this project's record nor the chat server holds a thread ${thread} in ${where}.${questionWayOn(thread)} ${nothing}`,
  );
}

/** The master's post in a named thread of its room, screened for the room's readers and recorded as the master's. */
async function postInNamedThread(
  actor: Actor,
  rooms: readonly Postable[],
  input: SupportMasterPostRequest & { thread: string },
): Promise<Posted> {
  const found = await roomOfThread(rooms, input.rid, input.thread, undefined, actor.projectId);
  if (!found.ok) return found;
  const { at, conversationId } = found.value;
  const room = at.room;
  if (isQuestionThread(input.thread)) return questionThreadRefusal(input.thread);
  // a room its project's master voices: the master answers in the thread, trusted with what it posts (ISS-1885)
  if (await isVoiced(room)) return postInVoicedThread(actor, room, input);
  if (input.attachments?.length) return noFileRefusal();
  const unvoiced = promiseNotVoicedRefusal(input) ?? askNotInVoicedThreadRefusal(input);
  if (unvoiced) return unvoiced;
  if (!at.team) return usersThreadRefusal(room.rid, input.thread);
  if (!input.report) return notAReportRefusal(room.rid);
  const unreal = await reportRefusal(actor.projectId, room.rid, input.report);
  if (unreal) return unreal;
  const text = await scrubbedForRoom(room, input.text);
  const admitted = await screenForThread(
    room,
    conversationId,
    input.thread,
    text,
    doorOf(at),
    TOOL,
  );
  if (!admitted.ok) return admitted;
  if (await memberWroteIn(room.id, input.thread))
    return memberThreadRefusal(room.rid, input.thread);
  // one voice: it replaces the bot's answer to the current request rather than standing beside it (ISS-1243)
  const placed = await postInOneVoice({
    room,
    thread: input.thread,
    conversationId,
    ...admitted.value,
    followsUp: input.followsUp,
    report: input.report ? { key: input.report, projectId: actor.projectId } : undefined,
  });
  if (!placed.ok) return placed;
  const posted = placed.value;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: posted.conversationId,
    thread: input.thread,
    kind: 'routed',
    actorKind: 'session',
    tool: TOOL,
    input: {
      text,
      by: actor.userId,
      ...forOf(actor, room),
      ...(posted.replaced ? { replaced: posted.replaced } : {}),
      ...(input.report ? { report: input.report } : {}),
      ...(input.answers ? { answers: input.answers } : {}),
      ...(input.matter ? { matter: matterKey(input.matter) } : {}),
      ...(input.tookAsk ? { tookAsk: true } : {}),
    },
    externalId: posted.messageId,
  });
  return {
    ok: true,
    value: {
      rid: room.rid,
      messageId: posted.messageId,
      thread: input.thread,
      ...placedAs(posted),
    },
  };
}

/**
 * The master's post where a room's top level would take it (`thread.ts:topLevelThreadOf`, `to`):
 * its project's own thread of an operations room recording one, else (`thread` null) the report
 * thread of a room the team reads, opened once the post is screened, so a
 * refused post opens nothing (ISS-1224); never its top level. Screened as a top-level post is, as
 * everyone reads it, recorded as the master's and answered with which it went in (`landedIn`).
 */
async function postAtTop(
  actor: Actor,
  at: Postable,
  given: string,
  thread: string | null,
  report: string | undefined,
  promised: Pick<SupportMasterPostRequest, 'promise' | 'closes' | 'ask' | 'matter'> = {},
): Promise<Posted> {
  const room = at.room;
  const unvoiced = promiseNotVoicedRefusal(promised) ?? askNotInVoicedThreadRefusal(promised);
  if (unvoiced) return unvoiced;
  if (!report) return notAReportRefusal(room.rid);
  const unreal = await reportRefusal(actor.projectId, room.rid, report);
  if (unreal) return unreal;
  const text = await scrubbedForRoom(room, given);
  const admitted = await screenForThread(room, null, TOP_LEVEL, text, doorOf(at), TOOL, thread);
  if (!admitted.ok) return admitted;
  let to = thread;
  if (!to) {
    const report = await reportThreadFor(room, [text]);
    if (!report.ok) return report;
    to = report.value;
  }
  // the project's own thread of an operations room is a member's too once one writes in it (ISS-1568):
  // the words are then the room agent's, the same refusal a named thread a member wrote in takes
  if (await memberWroteIn(room.id, to)) return memberThreadRefusal(room.rid, to);
  const posted = await postInThread({
    room,
    thread: to,
    text: admitted.value.text,
    proof: admitted.value.proof,
  });
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: posted.conversationId,
    thread: to,
    kind: 'announced',
    actorKind: 'session',
    tool: TOOL,
    input: {
      text,
      by: actor.userId,
      ...forOf(actor, room),
      report,
      ...(promised.matter ? { matter: matterKey(promised.matter) } : {}),
    },
    externalId: posted.messageId,
  });
  return {
    ok: true,
    value: {
      rid: room.rid,
      messageId: posted.messageId,
      thread: to,
      landedIn: thread ? 'project-thread' : 'report-thread',
    },
  };
}

/** The room of the named ones recording `thread` as the project's own thread, or null. */
export async function roomRecording(
  projectId: string,
  rooms: readonly Postable[],
  rid: string | undefined,
  thread: string,
): Promise<Postable | null> {
  for (const at of rooms) {
    if (rid && at.room.rid !== rid) continue;
    if ((await projectThreadOfRoom(at.room, projectId)) === thread) return at;
  }
  return null;
}

async function askOfQuestion(
  projectId: string,
  input: SupportMasterPostRequest,
): Promise<Outcome<SupportMasterPostRequest>> {
  if (!input.ask || !input.asks || (await askableQuestion(projectId, input.asks)) !== 'open')
    return { ok: true, value: input };
  if (input.ask.question && input.ask.question !== input.asks)
    return no(
      'SUPPORT_ASKS_UNKNOWN',
      '/ask/question',
      `\`ask.question\` names question ${input.ask.question} and \`asks\` names question ${input.asks}: a post puts one question; name the same id in both, or leave \`ask.question\` out. Nothing was posted.`,
    );
  return { ok: true, value: { ...input, ask: { ...input.ask, question: input.asks } } };
}

/**
 * Posts the master's text in a room its project binds, as that room's bot: in the thread it names,
 * its project's own thread of an operations room recording one, or in the report thread of the team
 * room it names or the project's one team room, never at a top level; recorded as the master's.
 */
export async function postAsMaster(actor: Actor, asked: SupportMasterPostRequest): Promise<Posted> {
  const empty = noContentRefusal(asked.text, '/text');
  if (empty) return empty;
  if (asked.asks) {
    const unknown = await asksRefusal(actor.projectId, asked.asks);
    if (unknown) return no(unknown.code, '/asks', unknown.detail);
  }
  const named = await askOfQuestion(actor.projectId, asked);
  if (!named.ok) return named;
  const input = named.value;
  const resend = await resendRefusal(actor.projectId, input.text, input.asks);
  if (resend)
    return no(
      resend.code === 'open' ? 'SUPPORT_POST_REPEATS_OPEN_ASK' : 'SUPPORT_POST_ASK_ANSWERED',
      '/text',
      resend.detail,
    );
  const told = await matterToldRefusal(actor.projectId, input);
  if (told) return told;
  const pre = input.settles
    ? await settleQuestion(actor.projectId, input.answers, input.settles, false)
    : null;
  if (pre && !pre.ok) return pre;
  const posted = await postAsMasterIn(actor, input);
  const note = await askedNote(actor.projectId, input, posted);
  const withSettled = await settledOnto(actor.projectId, input, posted);
  return note && withSettled.ok ? { ok: true, value: { ...withSettled.value, note } } : withSettled;
}

async function postAsMasterIn(actor: Actor, input: SupportMasterPostRequest): Promise<Posted> {
  await requireCan(actorFor(actor.userId), 'project.write', projectResource(actor.projectId));
  const files = input.attachments?.length ? noFileRefusal() : null;
  // a room whose binding names this project in agent.projects takes its master's posts too (ISS-1230)
  const { rooms, own, followed } = await masterReach(actor.projectId, input.rid);
  // a named room this master does not voice refuses the file first, whoever hosts it (ISS-1568, FB-1821)
  if (files && input.rid) {
    const named = rooms.find((r) => r.room.rid === input.rid)?.room;
    if (!named || !(await isVoiced(named))) return files;
  }
  if (input.rid && !rooms.some((r) => r.room.rid === input.rid)) {
    return roomRefusal(actor.projectId, input.rid, rooms);
  }
  const unserved = await postClaimRefusal(actor.projectId, input);
  if (unserved) return unserved;
  if (input.thread) {
    const recording = await roomRecording(actor.projectId, rooms, input.rid, input.thread);
    if (recording) {
      // a voiced room's master answers in its own thread as in any other: before the report branch (ISS-1885)
      if (await isVoiced(recording.room))
        return postInVoicedThread(
          actor,
          recording.room,
          input as typeof input & { thread: string },
        );
      return files ?? postAtTop(actor, recording, input.text, input.thread, input.report, input);
    }
    // another project's shared operations room takes this project's posts in its own thread alone,
    // or in one it has standing in (ISS-1439); the reads apply the same rule (`sharedReach`)
    const reach = await sharedReach(
      actor.projectId,
      followed,
      input.rid,
      input.thread,
      'Nothing was posted.',
    );
    if (reach?.ok)
      return postInNamedThread(actor, [reach.value], { ...input, thread: input.thread });
    if (reach) return reach;
    const open = rooms.filter((r) => !followed.includes(r) || !isShared(r.room));
    return postInNamedThread(actor, open, { ...input, thread: input.thread });
  }
  // a room its project's master voices takes a post naming it and no thread as the opening of one: how a
  // master asks a person there for an approval (FB-1130, ISS-1885); a room nobody voices keeps its refusal
  const opening = input.rid ? rooms.find((r) => r.room.rid === input.rid) : undefined;
  if (opening && (await isVoiced(opening.room)))
    return openVoicedThread(actor, opening.room, input);
  if (files) return files;
  // naming no room, a post goes to the project's own; a followed room takes one it names
  const chosen = topLevelRoomOf(input.rid ? rooms : own, input.rid);
  if (!chosen.ok) return chosen;
  // a shared operations room takes it in the project's own thread; any other in its report thread
  const to = await topLevelThreadOf(chosen.value.room, actor.projectId, true);
  if (!to.ok) return to;
  return postAtTop(actor, chosen.value, input.text, to.value, input.report, input);
}
