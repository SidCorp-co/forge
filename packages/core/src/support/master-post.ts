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
import { findBindingWithConnectionById } from '../integrations/index.js';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import { orgSiblingProjects } from '../projects/index.js';
import { teamOnlyRoom } from './grants.js';
import {
  memberThreadRefusal,
  noFileRefusal,
  notAReportRefusal,
  questionThreadRefusal,
  questionWayOn,
  ridsOf,
  usersRoomRefusal,
  usersThreadRefusal,
} from './master-post-refusals.js';
import { rootOf } from './master-post-root.js';
import { askNotInVoicedThreadRefusal, promiseNotVoicedRefusal } from './master-promise.js';
import { reportRefusal } from './master-report.js';
import { masterVoiceOf } from './master-voice.js';
import { askedNote, asksRefusal, resendRefusal } from './master-voice-asked.js';
import { isVoiced, openVoicedThread, postInVoicedThread } from './master-voice-post.js';
import { placedAs, postInOneVoice } from './one-voice.js';
import { agentProjectSlugs } from './ops-scope.js';
import { no, type Outcome } from './outcome.js';
import { settledOnto, settleQuestion } from './question-settle.js';
import { roomHandedQuestion } from './question-task.js';
import { postClaimRefusal } from './released-claim.js';
import { reportThreadFor } from './report-thread.js';
import { boundButUndeclared, declareSupportRooms, heldElsewhere, roomIsBound } from './rooms.js';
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

export interface Postable {
  room: RoomRow;
  team: boolean;
}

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
        // a room whose binding gives this project's master the voice is its to post in (ISS-1885)
        ((await masterVoiceOf(room))?.projects ?? []).includes(self.slug);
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

const doorOf = (p: Postable): SessionDoor => (p.team ? 'operations-reply' : 'support-reply');
const WHERE_BOUND = 'Project settings → Integrations → Rocket.Chat';

/** Why a room the project held once takes no post now. */
async function whyUnbound(room: RoomRow): Promise<string> {
  const pair = await findBindingWithConnectionById(room.bindingId);
  const why = !pair
    ? 'the binding that named it is gone'
    : !pair.binding.active
      ? `its binding ${room.bindingId} is switched off`
      : !pair.connection.active
        ? `its Rocket.Chat connection ${pair.connection.id} is switched off`
        : `its binding ${room.bindingId} no longer names it`;
  return (await heldElsewhere(room.rid, room))
    ? `${why}, and another project's binding answers that group now, so a post there is that project's master's`
    : `${why}; a project admin switches the binding on, or names the room in it again, in ${WHERE_BOUND}`;
}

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
      `thread ${thread} is in room ${root.rid}, not in ${where}${rid ? '' : ', the rooms this project binds'}. ${nothing}`,
    );
  }
  for (const other of rooms) {
    if (named.includes(other)) continue;
    if (await threadConversation(other.room.id, thread)) {
      return no(
        'SUPPORT_THREAD_OF_ANOTHER_ROOM',
        '/thread',
        `thread ${thread} is in room ${other.room.rid}, not in ${where}. ${nothing}`,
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
  // every other room is spoken in by its agent, which posts a master's file (ISS-1568, ISS-2180)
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
  promised: Pick<SupportMasterPostRequest, 'promise' | 'closes' | 'ask'> = {},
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

/**
 * Posts the master's text in a room its project binds, as that room's bot: in the thread it names,
 * its project's own thread of an operations room recording one, or in the report thread of the team
 * room it names or the project's one team room, never at a top level; recorded as the master's.
 */
export async function postAsMaster(actor: Actor, input: SupportMasterPostRequest): Promise<Posted> {
  if (input.asks) {
    const unknown = await asksRefusal(actor.projectId, input.asks);
    if (unknown) return no('SUPPORT_ASKS_UNKNOWN', '/asks', unknown);
  }
  const resend = await resendRefusal(actor.projectId, input.text);
  if (resend) return no('SUPPORT_POST_REPEATS_OPEN_ASK', '/text', resend);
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
  // only a room its master voices takes the master's file itself (ISS-2180); any other refuses it below
  const files = input.attachments?.length ? noFileRefusal() : null;
  // a room named that is no voiced room of this project refuses the file before any room is looked for (ISS-1568)
  if (files && input.rid) {
    const named = (await roomsOfProject(actor.projectId)).find((r) => r.rid === input.rid);
    if (!named || !(await isVoiced(named))) return files;
  }
  // a room whose binding names this project in agent.projects takes its master's posts too (ISS-1230)
  const { rooms, own, followed } = await masterReach(actor.projectId, input.rid);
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
