// The screen every line the session writes passes before it is posted (REQ-75): `support-reply` for
// readers who hold no role, where developer detail is refused, and `operations-reply` for the team
// a room was bound for. No room takes an internal code (ISS-872, ISS-873): an issue key, an MR or PR
// number, an environment variable's name, a commit sha or a credential word is refused by name,
// save in a reply inside a member's own thread of a room the team reads, where they asked for the
// detail. A refused line is recorded and nothing is posted. An issue key is one under a prefix Forge
// issues, less the codes the project declared its people's own (ISS-1107, `keyPrefixesFor`).

import type { ProvenMessage } from '@forge/contracts/messaging';
import { screened } from '../conversations/index.js';
import { everyIssuePrefix } from '../issues/index.js';
import { webBaseUrl } from '../lib/web-base-url.js';
import { refusalsOf } from '../messaging/contract.js';
import {
  ISSUE_KEY,
  internalCodesIn,
  keyPrefixesOf,
  PLACE_KINDS,
  PLACE_WAY_ON,
  PLAIN_WORDS_SHAPE,
  USER_FACING_CODES_DOOR,
} from '../messaging/internal-codes.js';
import { screenReplyAtDoor } from '../messaging/reply-screen.js';
import { readProjectDocument } from '../project-config/index.js';
import { capacityTalkRefusal } from './capacity-talk.js';
import { readersOf, teamOnlyRoom } from './grants.js';
import { refusedDraftsSince, withHandoff } from './guard-teaching.js';
import { interimPostRefusal } from './interim-post.js';
import type { Outcome } from './outcome.js';
import { permissionTalkRefusal } from './permission-talk.js';
import { processWordRefusal } from './process-words.js';
import { type Refusal, refusalOf } from './refusals.js';
import { roomSessionOf } from './room-session-config.js';
import { isCoreThread } from './rules.js';
import { agreedFilingsIn, insertAction, type RoomRow, threadMembers } from './store.js';
import { TOP_LEVEL } from './thread.js';

/** Where a master hands a room's bot what it wants said in the room, said by each refusal of its own post. */
export const MASTER_TELL_DOOR =
  '`POST /api/projects/:id/support/master-tells` with `{ thread, facts, rid? }`; the bot tells the room in its own words.';

export type SessionDoor = 'support-reply' | 'operations-reply' | 'room-session-reply';

/** The acts that answer a member in their own thread; every other act (a question, an announcement, a finding) is plain words. */
const MEMBER_REPLY_TOOLS: ReadonlySet<string> = new Set(['reply', 'route', 'master_post']);

/**
 * Why this post may carry no internal code, or null where it may (ISS-873): only a reply inside a
 * thread a member wrote in, in a room the team reads, where that member asked for the detail. A post
 * screened as the top level is while it goes into a thread the whole room reads (a project's own
 * thread, a report thread) names that thread as `sharedThread`, so the reason says where it was going.
 */
export async function codesBarredBecause(
  room: RoomRow,
  thread: string,
  tool: string,
  sharedThread: string | null = null,
): Promise<string | null> {
  if ((await readersOf(room)) === 'users') return `${room.rid} is read by the product's users`;
  // ISS-1466: a master's words are the team's in a room only the team can be in; any other room's
  // binding saying `readers: team` does not keep the product's people out of it
  if (tool === 'master_post' && !(await teamOnlyRoom(room))) {
    return `${room.rid} is a room the product's people may read whatever its binding's readers say, and a master's post is never the team's own report there`;
  }
  if (thread === TOP_LEVEL && sharedThread)
    return `thread ${sharedThread} of ${room.rid} is read by everyone in the room, as its top level is`;
  if (thread === TOP_LEVEL)
    return `a post at the top level of ${room.rid} is read by everyone there`;
  if (isCoreThread(thread)) return `a post for ${thread} is no member's thread`;
  if (!MEMBER_REPLY_TOOLS.has(tool)) {
    return `${tool} asks or tells someone something unprompted, and that is said in plain words in every room`;
  }
  if ((await threadMembers(room.id, thread)).length === 0) {
    return `no member wrote in thread ${thread} of ${room.rid}, so nobody asked for the detail`;
  }
  return null;
}

/** The prefixes a post in `projectId`'s rooms is read for issue keys under (ISS-1107). */
export async function keyPrefixesFor(projectId: string): Promise<readonly string[]> {
  const [prefixes, held] = await Promise.all([everyIssuePrefix(), readProjectDocument(projectId)]);
  return keyPrefixesOf(prefixes, held?.document.userFacingCodes ?? []);
}

/** The refusal `no` builds, as the list a screen collects. */
const refusalsOfNo = (code: Refusal['code'], path: string, detail: string): Refusal[] => [
  refusalOf(code, path, detail),
];

/**
 * Every guard reads the draft and every one that tripped comes back in the one refusal (ISS-1602):
 * `earlier` are the refusals a caller's own guard (a reply's mentions) already recorded for it. The
 * third refused draft of a turn is told the stated handoff (`guard-teaching.ts`).
 */
export async function screenForThread(
  room: RoomRow,
  conversationId: string | null,
  thread: string,
  text: string,
  door: SessionDoor,
  tool: string,
  sharedThread: string | null = null,
  earlier: readonly Refusal[] = [],
): Promise<Outcome<{ text: string; proof: ProvenMessage }>> {
  // a room one room session voices keeps only the secret screen: no guard, no internal-code bar (ISS-1678)
  if (await roomSessionOf(room)) {
    // one narrow rule beside the secret scrub: no capacity or configuration talk in a users' room (ISS-1717)
    const capacity = await capacityTalkRefusal(room, conversationId, thread, text, tool);
    if (capacity) return capacity;
    return screenForRoomSession(room, conversationId, thread, text, tool);
  }
  // Records are written lowest priority first (the reply screen, the guards, the internal codes), so
  // the last refused record of a draft is its first refusal (`tell-outcome.ts` reads the last one).
  const filed = await agreedFilingsIn(room.id, thread);
  const verdict = await screenReplyAtDoor(door, {
    projectId: room.projectId,
    segments: [text],
    toolCalls: [],
    progress: null,
    // a filing support.agree made in this thread grounds a reply naming its key (ISS-1235)
    agreedRecords: filed.map((ref) => ({ kind: 'feedback', ref })),
  });
  const admitted = screened(text, door, verdict);
  const screenRefusals: Refusal[] = [];
  if (!admitted?.proof) {
    const why = refusalsOf(verdict).map(
      (r) => `${r.rule}: ${r.why}${r.quote ? ` ("${r.quote}")` : ''} — ${r.shape}`,
    );
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId,
      thread,
      kind: 'refused',
      actorKind: 'session',
      tool,
      input: { text, door },
      output: { screen: why },
    });
    screenRefusals.push(
      ...refusalsOfNo(
        'SUPPORT_REPLY_REFUSED',
        '/text',
        `nothing was posted: ${why.join('; ') || 'the screen refused the reply'}. Rewrite it and reply again.`,
      ),
    );
  }
  const taken: Refusal[][] = [];
  for (const guard of [processWordRefusal, interimPostRefusal, permissionTalkRefusal]) {
    const out = await guard(room, conversationId, thread, text, tool);
    taken.push(out && !out.ok ? out.refusals : []);
  }
  const [process, interim, permission] = taken as [Refusal[], Refusal[], Refusal[]];
  const codeRefusals: Refusal[] = [];
  const found = internalCodesIn(text, await keyPrefixesFor(room.projectId), webBaseUrl());
  // a box path, a file link and a localhost link open nothing for anyone in a room (ISS-1567): refused
  // wherever the post goes, while the other codes are refused only where the reader may not see them
  const places = found.filter((c) => PLACE_KINDS.has(c.kind));
  const barred =
    found.length > places.length
      ? await codesBarredBecause(room, thread, tool, sharedThread)
      : null;
  const codes = barred ? found : places;
  if (codes.length > 0) {
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId,
      thread,
      kind: 'refused',
      actorKind: 'session',
      tool,
      input: { text, door },
      output: { code: 'SUPPORT_INTERNAL_CODE', codes },
    });
    const viaBot =
      tool === 'master_post'
        ? ` To tell a room what came of work, hand its bot the facts: ${MASTER_TELL_DOOR}`
        : '';
    const ownCodes = codes.some((c) => c.kind === ISSUE_KEY) ? ` ${USER_FACING_CODES_DOOR}.` : '';
    const onlyPlaces = codes.every((c) => PLACE_KINDS.has(c.kind));
    const shape = onlyPlaces
      ? `${PLACE_WAY_ON}.`
      : `${PLAIN_WORDS_SHAPE}. Codes are shown only in a reply inside the thread of a team member who asked for the detail.${ownCodes}${codes.some((c) => PLACE_KINDS.has(c.kind)) ? ` ${PLACE_WAY_ON}.` : ''}`;
    codeRefusals.push(
      ...refusalsOfNo(
        'SUPPORT_INTERNAL_CODE',
        '/text',
        `nothing was posted: ${barred ?? 'nobody in a room can open it'}, and the post holds ${codes.map((c) => `${c.kind} "${c.quote}"`).join(', ')}. ${shape}${viaBot}`,
      ),
    );
  }
  const refusals = [
    ...earlier,
    ...codeRefusals,
    ...permission,
    ...interim,
    ...process,
    ...screenRefusals,
  ];
  if (refusals.length === 0 && admitted?.proof) {
    return { ok: true, value: { text, proof: admitted.proof } };
  }
  return { ok: false, refusals: withHandoff(refusals, await refusedDraftsSince(room.id, thread)) };
}

/**
 * A room session's reply (ISS-1678, REQ-121 BC-6): screened at `room-session-reply`, whose one rule is
 * the secret scrub, and nothing else. The process-word, interim-post and permission guards, the
 * internal-code bar and the audience rules of the other doors are not read: the session answers in
 * its own words and the room's record shows what it said. A refused draft is recorded like any other.
 */
async function screenForRoomSession(
  room: RoomRow,
  conversationId: string | null,
  thread: string,
  text: string,
  tool: string,
): Promise<Outcome<{ text: string; proof: ProvenMessage }>> {
  const door = 'room-session-reply';
  const verdict = await screenReplyAtDoor(door, {
    projectId: room.projectId,
    segments: [text],
    toolCalls: [],
    progress: null,
  });
  const admitted = screened(text, door, verdict);
  if (admitted?.proof) return { ok: true, value: { text, proof: admitted.proof } };
  const why = refusalsOf(verdict).map(
    (r) => `${r.rule}: ${r.why}${r.quote ? ` ("${r.quote}")` : ''} — ${r.shape}`,
  );
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread,
    kind: 'refused',
    actorKind: 'session',
    tool,
    input: { text, door },
    output: { screen: why },
  });
  return {
    ok: false,
    refusals: refusalsOfNo(
      'SUPPORT_REPLY_REFUSED',
      '/text',
      `nothing was posted: ${why.join('; ')}. Say where the secret is kept, never its value, and reply again.`,
    ),
  };
}
