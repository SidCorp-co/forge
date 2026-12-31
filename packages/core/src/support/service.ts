// What a support group's session does in a thread (REQ-75): read it (BC-16), list and run its
// granted diagnose tools (BC-12), and reply (BC-11), every reply scrubbed and screened before it is
// posted. Searching is `search.ts`, proposing a fix `fixes.ts`, recording Feedback `record.ts`.

import { readMessages } from '../conversations/index.js';
import { findBindingWithConnectionById } from '../integrations/index.js';
import type { RocketChatBindingConfig } from '../integrations/rocketchat/index.js';
import {
  type BoundSupportTool,
  callGranted,
  planSupportCall,
  type SupportCallArgs,
  type SupportCallResult,
  supportApisOf,
} from '../integrations/support-api/index.js';
import { askerOf, mentionRefusal, readerOf } from './channel.js';
import { settleLatency } from './delivery.js';
import { readersOf } from './grants.js';
import { endLastResortWait } from './last-resort.js';
import { operationsThreadLines } from './operations-thread-read.js';
import { knownThread, no, type Outcome, threadUnknown } from './outcome.js';
import { lastPost, postedFacts } from './post-budget.js';
import type { Refusal } from './refusals.js';
import { choicesMissingInText, type ReplyCard, replyAttachments } from './reply-attachments.js';
import { screenedCard } from './reply-card-screen.js';
import { decisionsIn } from './reply-metrics.js';
import {
  postShapeNote,
  type ReplayVisual,
  roomReplyMaxLines,
  shapeFindingsIn,
} from './reply-shape.js';
import { postReplyShots, stageReplyShots } from './reply-shots.js';
import { postReadFacts } from './room-incident-note.js';
import { readAgentPost } from './room-incident-watch.js';
import { readableRoomOnRid } from './room-search.js';
import { unplacedSilenceRefusal } from './room-tree.js';
import { limitsOf } from './rules.js';
import { type SessionDoor, screenForThread } from './screen.js';
import { replyMarksOf } from './screen-claims.js';
import { insertAction, type RoomRow } from './store.js';
import { roomReadingThread } from './technical-thread-room.js';
import { actingThread, noteInThread, postInThread, scrubbedForRoom } from './thread.js';
import { ANSWERED_ELSEWHERE } from './thread-answer.js';
import { type NamedRequest, resultOwed } from './thread-requests.js';

export type { Outcome } from './outcome.js';

/**
 * A thread's recorded lines, oldest first, each with the id the chat server gave it, so a message
 * the session was never handed (written before its restart) can still be cited (ISS-1106); null
 * on a line core wrote for itself.
 */
export async function readThread(
  room: RoomRow,
  thread: string,
  from: { room?: string | undefined; lines?: number | undefined } = {},
): Promise<
  Outcome<{ id: string | null; role: string; from: string | null; text: string; at: string }[]>
> {
  // a thread of another bound room of the project (ISS-1607): the project's own groups alone
  let holder: RoomRow;
  if (from.room && from.room !== room.rid) {
    const named = await readableRoomOnRid(room, from.room);
    if (!named.ok) return named;
    holder = named.value;
  } else {
    holder = await roomReadingThread(room, thread);
  }
  // an operations room's thread is read from the room's record, replies and all (ISS-1726)
  if (holder.kind === 'operations') {
    const recorded = await operationsThreadLines(holder, thread, from.lines ?? 60);
    if (recorded.length > 0) {
      return {
        ok: true,
        value:
          holder === room
            ? recorded
            : await Promise.all(
                recorded.map(async (l) => ({ ...l, text: await scrubbedForRoom(room, l.text) })),
              ),
      };
    }
  }
  const conversationId = await knownThread(holder, thread);
  if (!conversationId) return threadUnknown(thread);
  const lines = await readMessages(conversationId, from.lines ?? 60);
  return {
    ok: true,
    value: await Promise.all(
      lines.map(async (m) => ({
        id: m.externalId,
        role: m.role,
        from: m.role === 'user' ? (m.authorLabel ?? m.authorKey ?? null) : null,
        text: holder === room ? m.content : await scrubbedForRoom(room, m.content),
        at: m.createdAt.toISOString(),
      })),
    ),
  };
}

/**
 * What the session may call: each granted tool's name, kind, summary and arguments, and the binding
 * (the workspace) it reads; never the credential.
 */
export async function listTools(room: RoomRow): Promise<Outcome<Omit<BoundSupportTool, 'path'>[]>> {
  const { tools } = await supportApisOf(room.projectId);
  return { ok: true, value: tools.map(({ path: _path, ...t }) => t) };
}

/** Run a granted diagnose tool; the session is handed what came back, the thread nothing (BC-12). */
export async function runDiagnose(
  room: RoomRow,
  input: { thread: string; tool: string; args: SupportCallArgs },
): Promise<Outcome<SupportCallResult>> {
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  const apis = await supportApisOf(room.projectId);
  if (apis.bindings.length === 0)
    return no(
      'SUPPORT_TOOLS_UNBOUND',
      '/tool',
      'this project grants its support session no tools: bind a support-api integration first',
    );
  const planned = planSupportCall({
    apis,
    name: input.tool,
    kind: 'diagnose',
    args: input.args,
  });
  const refusedWith = async (code: Refusal['code'], detail: string) => {
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId,
      thread: input.thread,
      kind: 'refused',
      actorKind: 'session',
      tool: input.tool,
      input: input.args,
      output: { code, detail },
    });
    await noteInThread(conversationId, `Refused ${input.tool}: ${detail}`);
    return no<SupportCallResult>(code, '/tool', detail);
  };
  if ('refusal' in planned) return refusedWith(planned.refusal.code, planned.refusal.detail);
  const config = await roomConfig(room);
  // the call goes out with the credential of the binding that grants the tool, and no other's
  const called = await callGranted({
    plan: planned.plan,
    config: planned.api.config,
    headers: planned.api.headers,
    maxBytes: limitsOf(config).responseMaxBytes,
  });
  if ('refusal' in called) return refusedWith(called.refusal.code, called.refusal.detail);
  const { result } = called;
  // REQ-75 r8 BC-12, BC-15: a check is recorded on its action and posts nothing in the room; the
  // session's answer is the thread's only message
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread: input.thread,
    kind: 'diagnose',
    actorKind: 'session',
    tool: input.tool,
    input: input.args,
    output: result,
  });
  return { ok: true, value: result };
}

async function roomConfig(room: RoomRow) {
  const pair = await findBindingWithConnectionById(room.bindingId);
  const config = (pair?.binding.config ?? null) as RocketChatBindingConfig | null;
  return config?.support ?? null;
}

/**
 * Post the session's reply in a thread: scrubbed, its mentions held to one person the channel lists
 * (REQ-75 r6 BC-34), then screened for whom it answers (BC-37): plain words for an asker holding only
 * User or Product roles, detail for a Technical or Maintenance one, and for an asker the channel does
 * not hold yet, the room's readers (a support group's users, unless bound `readers: team`; an
 * operations room's team).
 */
export async function reply(
  room: RoomRow,
  input: {
    thread: string;
    text: string;
    why?: string | undefined;
    turn?: string | null | undefined;
    request?: NamedRequest | undefined;
    shots?: string[] | undefined;
    noPersonData?: string[] | undefined;
    card?: ReplyCard | undefined;
    choices?: string[] | undefined;
    tookAsk?: true | undefined;
  },
): Promise<Outcome<{ messageId: string | null; posting?: string[] }>> {
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  // a post naming the request it answers is admitted in the thread that keeps the matter (ISS-1314)
  const owed = input.request ? await resultOwed(room.id, input.thread, input.request) : null;
  if (owed && !owed.ok && owed.why === 'unknown') {
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId,
      thread: input.thread,
      kind: 'refused',
      actorKind: 'session',
      tool: 'reply',
      input: { text: input.text, ...(input.request ? { request: input.request } : {}) },
      output: { code: 'SUPPORT_ONE_RESULT_PER_REQUEST' },
    });
    return no(
      'SUPPORT_ONE_RESULT_PER_REQUEST',
      owed.pointer,
      noResultOwed(owed.why, input.request),
    );
  }
  const elsewhere = owed?.ok ? owed.elsewhere : null;
  const text = await scrubbedForRoom(room, input.text);
  const asker = await askerOf(room, input.thread);
  const mentions = await mentionRefusal<{ messageId: string | null }>(
    room,
    text,
    asker.username,
    input.thread,
  );
  if (mentions) {
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId,
      thread: input.thread,
      kind: 'refused',
      actorKind: 'session',
      tool: 'reply',
      input: { text },
      output: { refusals: mentions.ok ? [] : mentions.refusals },
    });
  }
  // the mention guard's refusal rides with the screen's, so one refusal names every guard (ISS-1602)
  const admitted = await screenForThread(
    room,
    conversationId,
    input.thread,
    text,
    await doorOf(room, asker.member),
    'reply',
    null,
    mentions && !mentions.ok ? mentions.refusals : [],
  );
  if (!admitted.ok) return admitted;
  // a card's words are screened as the reply's are, and scrubbed, before the chat draws them (ISS-1562)
  const card = input.card
    ? await screenedCard(
        room,
        conversationId,
        input.thread,
        await doorOf(room, asker.member),
        input.card,
      )
    : null;
  if (card && !card.ok) return card;
  // a look's shots are checked and staged before the text goes out (ISS-1386)
  const staged = await stageReplyShots(room, input.thread, input.shots, input.noPersonData);
  if (!staged.ok) return staged;
  // where the thread's budget stands before this post is recorded (ISS-1535): a fact handed back, never a refusal
  const before = new Date();
  const previous = await lastPost(room.id, input.thread);
  const posted = await postInThread({
    room,
    thread: input.thread,
    text,
    proof: admitted.value.proof,
    attachments: replyAttachments({ card: card?.value, choices: input.choices }),
  });
  const marks = await replyMarksOf(text, input.turn);
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: posted.conversationId,
    thread: input.thread,
    kind: 'reply',
    actorKind: 'session',
    // why it answered, one line, kept for the daily review to tune the room's policy by (ISS-942)
    input: {
      text,
      ...(input.why ? { why: await scrubbedForRoom(room, input.why) } : {}),
      ...(elsewhere ? { request: elsewhere } : {}),
      ...(input.shots?.length ? { shots: input.shots } : {}),
      ...(input.noPersonData?.length ? { noPersonData: input.noPersonData } : {}),
      ...(card ? { card: card.value } : {}),
      ...(input.choices ? { choices: input.choices } : {}),
      ...(input.tookAsk ? { tookAsk: true } : {}),
    },
    // what it claims a screen shows and the looks its turn took, and a correction (ISS-1356)
    output: marks,
    externalId: posted.messageId,
  });
  const read = await readAgentPost(room, {
    messageId: posted.messageId,
    thread: input.thread,
    text,
  });
  if (elsewhere) await answeredElsewhere(room, input.thread, elsewhere, posted.messageId);
  const shots = await postReplyShots(room, staged.value, input.thread, posted.messageId);
  if (shots.failure) return shots.failure;
  const facts = postedFacts({
    previous,
    now: before,
    decisions: decisionsIn(text),
    correction: Boolean(marks?.correction),
  });
  facts.push(...postReadFacts(read, room));
  // a reply that carried shots owes no picture, as a master's post that carried one owes none
  const carried: ReplayVisual[] = input.shots?.length ? ['marked_screenshot', 'diagram'] : [];
  const offShape = postShapeNote(
    text,
    shapeFindingsIn(text, roomReplyMaxLines(room.kind), carried),
  );
  if (offShape) facts.push(offShape);
  if (input.tookAsk) {
    facts.push(
      'You marked this reply as taking an ask of the owner. Record it now if you have not: POST /api/projects/<projectId>/support/owner-asks { askedBy, what, carriedBy, dueAt }; an ask taken with no record within ten minutes is listed in his evening message. A time you promised comes from the queue: work nothing blocks is promised for today with its next step, and a later day needs `waitsOn` naming what blocks or waits, else the owner is told it names nothing.',
    );
  }
  // buttons a client may not draw: the options stand in the text too, said back as a fact (ISS-1562)
  const unlisted = input.choices ? choicesMissingInText(text, input.choices) : [];
  if (unlisted.length > 0) {
    facts.push(
      `Your text does not list ${unlisted.map((c) => `"${c}"`).join(', ')} as numbered lines, and a client that draws no buttons shows only the text: it stands, and a follow-up lists every option as "1. …" with your recommendation marked.`,
    );
  }
  return {
    ok: true,
    value: { messageId: posted.messageId, ...(facts.length > 0 ? { posting: facts } : {}) },
  };
}

/** Why a channel agent's post is no result owed, and what to do instead (REQ-77 BC-8, ISS-1314). */
function noResultOwed(why: 'answered' | 'unknown', request: NamedRequest | undefined): string {
  if (why === 'unknown') {
    return `no message ${request?.message} was asked in thread ${request?.thread} of this room, so this post answers no request. Nothing was posted. Name the request as you were handed it: its \`thread\` and its \`message\`.`;
  }
  if (request) {
    return `the request ${request.message} in thread ${request.thread} already has its result, posted there or in a thread that named it: one result per request. Nothing was posted. Keep what you have for the next message.`;
  }
  return 'your last post in this thread is its result, and no message has arrived there since: one result per request, never an acknowledgement or progress. Nothing was posted. Where this answers a request asked in another thread of this room and the matter is kept here, name it: support.reply { thread, text, request: { thread, message } }. Otherwise keep what you have until the next message in this thread, and answer all of it in that one post. Where the person here waits on work recorded or carried from another thread, promise them here with support.promise { thread, issue, environment }: Forge hands you a note in this thread once it is there, and that note opens your one post.';
}

/**
 * The request a reply in `thread` named, asked in another thread of the room, is answered (ISS-1314):
 * recorded in its own thread as that thread's result, posting nothing there, and the wait of every
 * message the session was handed there ends.
 */
async function answeredElsewhere(
  room: RoomRow,
  thread: string,
  request: NamedRequest,
  reply: string | null,
): Promise<void> {
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: await knownThread(room, request.thread),
    thread: request.thread,
    kind: 'routed',
    actorKind: 'session',
    tool: ANSWERED_ELSEWHERE,
    input: { message: request.message, thread, reply },
  });
  await settleLatency(room.id, request.thread, new Date());
  await endLastResortWait(room, request.thread);
}

/**
 * The session posts nothing for a message it was handed, and says why (ISS-942): recorded on the
 * room as `silent` with its reason, and as a system line on the thread's conversation, so a wrong
 * silence can be found and the room's policy tuned from real use. Code records it; it gates nothing.
 */
export async function staySilent(
  room: RoomRow,
  input: { thread: string; message?: string | undefined; reason: string },
): Promise<Outcome<{ silent: true }>> {
  // a notice thread Forge handed a task in is closed the same way (ISS-1347)
  const conversationId = await actingThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  const unplaced = await unplacedSilenceRefusal(conversationId, input.message);
  if (unplaced) return no('SUPPORT_REFUSED', '/message', unplaced);
  const reason = await scrubbedForRoom(room, input.reason);
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread: input.thread,
    kind: 'silent',
    actorKind: 'session',
    input: { reason, ...(input.message ? { message: input.message } : {}) },
  });
  await noteInThread(conversationId, `stayed silent: ${reason}`);
  return { ok: true, value: { silent: true } };
}

/** The door a reply to this asker passes (BC-37). */
export async function doorOf(
  room: RoomRow,
  member: Parameters<typeof readerOf>[0],
): Promise<SessionDoor> {
  if (room.kind !== 'operations') {
    const reader = readerOf(member);
    if (reader) return reader === 'detail' ? 'operations-reply' : 'support-reply';
  }
  return (await readersOf(room)) === 'team' ? 'operations-reply' : 'support-reply';
}
