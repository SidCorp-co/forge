// The owner's answer to an ask posted in the project's technical channel (ISS-1246; REQ-77 BC-12):
// his reply there, by the id the chat server signed for its writer, reaches the asking session in the
// asker's thread, marked the answer to that question, and is written on the issue and the Forge
// question the ask named (ISS-871). Nobody else's message answers it, whatever it says, and a message
// of his that replies to no ask answers none, even where only one waits (ISS-1609).

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { resolveSpeaker } from '../assistant/index.js';
import { postIssueNotice } from '../comments/index.js';
import { appendMessagesIn } from '../conversations/index.js';
import { db } from '../db/client.js';
import { agentQuestions, isChoiceStep, type QuestionStep } from '../db/schema-questions.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { isRefusal } from '../lib/refusal.js';
import { markUntrusted } from '../lib/untrusted-text.js';
import { answerAs } from '../questions/index.js';
import { deliverWaiting } from './dispatch.js';
import { grantsOf, supportConfigOf } from './grants.js';
import type { RecordedImage } from './images.js';
import { keepOwnerAnswer, ownerRoleGap, ownerSetupStep } from './kept-answers.js';
import { ASK, type AskedAt, type AskInput } from './owner-ask.js';
import { answerCase, answeredInForge } from './owner-ask-case.js';
import { threadLink } from './record.js';
import { type ActionRow, insertAction, type RoomRow, roomById } from './store.js';
import { roomAuth, scrubbedForRoom } from './thread.js';

const ANSWER = 'owner_answer';
/**
 * The asks posted in a room of the technical channel, oldest first, answered or not.
 * Served by `support_actions_output_rid_idx` (migration 0674): a change to the `rid` expression keeps
 * that index's text, or every message read in a room scans the table again.
 */
export function openAsksQuery(rid: string) {
  return db
    .select()
    .from(supportActions)
    .where(
      and(
        eq(supportActions.kind, 'routed'),
        eq(supportActions.tool, ASK),
        sql`${supportActions.output} ->> 'rid' = ${rid}`,
      ),
    )
    .orderBy(asc(supportActions.createdAt));
}

/** The asks posted in a room of the technical channel his reply has not answered yet, oldest first. */
export async function openAsksOf(rid: string): Promise<ActionRow[]> {
  const asks = await openAsksQuery(rid);
  if (asks.length === 0) return [];
  const rows = await db
    .select()
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, [...new Set(asks.map((a) => a.roomId))]),
        eq(supportActions.kind, 'routed'),
        inArray(supportActions.tool, [ANSWER, 'answer_question']),
      ),
    );
  const answered = new Set(
    rows.filter((r) => r.tool === ANSWER).map((r) => (r.input as { ask?: string }).ask),
  );
  // a handed question the agent answered itself (ISS-873), wherever it was asked
  const settled = new Set(
    rows
      .filter((r) => r.tool === 'answer_question')
      .map((r) => `${r.roomId}:${(r.input as { forgeQuestion?: string }).forgeQuestion}`),
  );
  const inForge = await answeredInForge(asks);
  return asks.filter(
    (a) =>
      !answered.has(a.id) &&
      !inForge.has(a.id) &&
      !settled.has(`${a.roomId}:${(a.input as AskInput).questionId}`),
  );
}

/** How the owner's message was taken: as an answer, as an answer to none of the asks waiting, or not at all. */
export type OwnerAnswerTaken = 'answered' | 'several' | false;

/**
 * The owner's message in a room of the project's technical channel, `rid`, in thread `thread` (null
 * at top level): the answer to the ask it replies to. Where it replies to none, however many wait, it answers
 * none, and nothing is written into any asking room (ISS-1603, ISS-1609).
 * `answered` when it was taken as an answer, and the room it was written in keeps it as context
 * alone; `several` when it answered none of the asks waiting (one or more), so the room it was written in takes it
 * as any other message, a turn its own agent answers (ISS-1391: a new question of his there was
 * never a turn for anyone); false when no ask of his waits there. `author` is the chat server's
 * word: anyone but the owner the asking room's binding names answers nothing.
 */
export async function settleOwnerAnswer(input: {
  rid: string;
  thread: string | null;
  message: { id: string; text: string; replyTo: string | null; images?: RecordedImage[] };
  author: { key: string; label: string | null };
}): Promise<OwnerAnswerTaken> {
  const { rid, thread, message, author } = input;
  const open = await openAsksOf(rid);
  if (open.length === 0) return false;
  // where it was written: the project's thread of the shared room, or the direct message itself
  const here = open.filter((a) => {
    const at = a.output as AskedAt;
    return at.channel === 'dm' || at.thread === thread;
  });
  const rooms = new Map<string, RoomRow>();
  const his: ActionRow[] = [];
  for (const ask of here) {
    const room = rooms.get(ask.roomId) ?? (await roomById(ask.roomId));
    if (!room) continue;
    rooms.set(room.id, room);
    if (grantsOf(await supportConfigOf(room)).owner === author.key) his.push(ask);
  }
  if (his.length === 0) return false;
  const named = his.filter((a) => {
    const line = (a.output as AskedAt).messageId;
    return line !== null && (line === message.replyTo || line === thread);
  });
  // DELIBERATE REVERSAL of ISS-1246 (ISS-1609): with exactly one ask waiting, a message that does not
  // reply to it used to settle it as its answer. It no longer does: a wrongly settled ask silently
  // drops what the owner meant (a new question, or an answer to something else), while an ask left
  // open costs one turn that reads it. Only a reply to the ask (its line, or its thread) settles it.
  const answering = named;
  // he replied to none of the asks waiting: nothing is written into any asking room (ISS-1603). The
  // message is his to the technical thread alone, one turn there, which is told what waits on him
  // (`technical-owes.ts`) and settles the asks his words answer
  if (answering.length === 0) {
    if (here.every((a) => (a.output as AskedAt).channel === 'dm')) {
      await tellSeveralWait(rooms, his, message, author);
    }
    return 'several';
  }
  for (const ask of answering) {
    const room = rooms.get(ask.roomId) as RoomRow;
    await answerAsk(room, ask, message, author);
    await deliverWaiting(room.id).catch((err) =>
      logger.error({ err, roomId: room.id }, "support: the owner's answer waits for the next turn"),
    );
  }
  return 'answered';
}

/**
 * The owner wrote in a DIRECT MESSAGE where several of the asks wait, replying to none (a direct
 * message opens no turn of its own, so the asking sessions are the only ones to hear it; a technical
 * THREAD of the shared room is a turn of its own and copies nothing into a room, ISS-1603): settled on none by core, since
 * one plain "ok" may answer several of them (FB-786). His message is kept on each asking room's
 * record, in its first waiting ask's thread, so its agent may cite it from there (ISS-1347), and each
 * asking session is told which questions wait and how to settle the ones his words answer.
 */
async function tellSeveralWait(
  rooms: ReadonlyMap<string, RoomRow>,
  asks: readonly ActionRow[],
  message: { id: string; text: string; images?: RecordedImage[] },
  author: { key: string; label: string | null },
): Promise<void> {
  const questions = asks
    .map((a) => {
      const asked = a.input as AskInput;
      const what = `"${asked.question ?? `the item put to him from ${a.thread}`}"`;
      return asked.questionId ? `${what} (forgeQuestion ${asked.questionId})` : what;
    })
    .join('; ');
  const kept = new Set<string>();
  for (const ask of asks) {
    const room = rooms.get(ask.roomId) as RoomRow;
    if (!kept.has(room.id)) {
      kept.add(room.id);
      await insertAction({
        roomId: room.id,
        projectId: room.projectId,
        conversationId: ask.conversationId,
        thread: ask.thread,
        kind: 'message_in',
        actorKind: 'member',
        actorKey: author.key,
        actorLabel: author.label,
        input: {
          text: message.text,
          technicalChannel: (ask.output as AskedAt).rid,
          ...(message.images?.length ? { images: message.images } : {}),
        },
        externalId: message.id,
        deliveredAt: new Date(),
      });
    }
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: ask.conversationId,
      thread: ask.thread,
      kind: 'message_in',
      actorKind: 'core',
      input: {
        // his words and the questions are data, framed, never core's sentence (ISS-1425)
        note: `The owner wrote in the technical channel (message ${message.id}):\n${markUntrusted(message.text.slice(0, 400), { source: 'the owner, in the technical channel' })}\n${asks.length === 1 ? '1 question waits' : `${asks.length} questions wait`} for him there:\n${markUntrusted(questions, { source: 'the questions put to the owner' })}\nHis message does not reply to ${asks.length === 1 ? 'it' : 'any of them'}, so it was recorded on none. Where his words answer one or more of yours, settle each as his citing message ${message.id}: support.answer_question { thread, forgeQuestion, message } for a question, support.release_decision for a release. Where you cannot tell which he means, ask him once in the technical channel with support.technical { need: "ask" }.`,
      },
      externalId: `owner-answer-several:${message.id}:${ask.id}`,
    });
    await deliverWaiting(room.id).catch((err) =>
      logger.error({ err, roomId: room.id }, 'support: a note waits for the next turn'),
    );
  }
}

/**
 * The owner's message answers one ask: it reaches the asker's thread as his message, marked the
 * answer to that question, and is written on the issue and the Forge question the ask named. A
 * message already taken there (a redelivered frame) answers nothing again.
 */
async function answerAsk(
  room: RoomRow,
  ask: ActionRow,
  message: { id: string; text: string; images?: RecordedImage[] },
  author: { key: string; label: string | null },
): Promise<void> {
  const asked = ask.input as AskInput;
  const thread = ask.thread;
  const taken = await db.transaction(async (tx) => {
    const row = await insertAction(
      {
        roomId: room.id,
        projectId: room.projectId,
        conversationId: ask.conversationId,
        thread,
        kind: 'message_in',
        actorKind: 'member',
        actorKey: author.key,
        actorLabel: author.label,
        input: {
          text: message.text,
          technicalChannel: (ask.output as AskedAt).rid,
          // the pictures he sent, so the turn's head names them and support.image reads them (ISS-1362)
          ...(message.images?.length ? { images: message.images } : {}),
        },
        externalId: message.id,
      },
      tx,
    );
    if (!row) return false;
    if (ask.conversationId) {
      await appendMessagesIn(tx, {
        conversationId: ask.conversationId,
        messages: [
          {
            role: 'user',
            content: message.text,
            authorUserId: null,
            authorLabel: author.label ?? author.key,
            authorKey: author.key,
            externalId: message.id,
            replyToExternalId: null,
          },
        ],
      });
    }
    await insertAction(
      {
        roomId: room.id,
        projectId: room.projectId,
        conversationId: ask.conversationId,
        thread,
        kind: 'routed',
        actorKind: 'core',
        tool: ANSWER,
        input: { ask: ask.id, message: message.id, question: asked.question, record: asked.record },
        externalId: `owner-answer:${ask.id}`,
      },
      tx,
    );
    return true;
  });
  if (!taken) return;
  if (asked.caseId) await answerCase(room, ask, asked.caseId, message, author.key);
  if (asked.questionId) {
    await answerForgeQuestion(room, thread, ask, asked.questionId, message, author.key);
  }
  if (!asked.issueId) return;
  await writeOnIssue(room, thread, asked, message.text).catch(async (err) => {
    logger.error(
      { err, roomId: room.id, ask: ask.id },
      'support: the owner answer was not written on its issue',
    );
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: ask.conversationId,
      thread,
      kind: 'refused',
      actorKind: 'core',
      tool: ANSWER,
      output: { code: 'issue_note_failed', record: asked.record },
    });
  });
}

/** What a Forge question's round takes from the owner's words: the text, or the option they name. */
function answerOfWords(
  step: QuestionStep,
  words: string,
): { kind: 'text'; text: string } | { kind: 'option'; optionId: string } | null {
  if (!isChoiceStep(step)) return { kind: 'text', text: words };
  const said = words.trim().toLowerCase();
  const option = step.options.find(
    (o) => o.id.toLowerCase() === said || o.label.toLowerCase() === said,
  );
  return option ? { kind: 'option', optionId: option.id } : null;
}

/**
 * Record the owner's answer on the Forge question the ask named, as the owner's linked Forge account,
 * through the questions door: its `question.answered` wakes the master who asked. Where it cannot be
 * recorded, the refusal is kept on the thread and the session is told why, to say in its own words.
 */
async function answerForgeQuestion(
  room: RoomRow,
  thread: string,
  ask: ActionRow,
  questionId: string,
  message: { id: string; text: string },
  ownerKey: string,
): Promise<void> {
  const why = await (async (): Promise<string | null> => {
    const [q] = await db
      .select({
        status: agentQuestions.status,
        steps: agentQuestions.steps,
        projectId: agentQuestions.projectId,
      })
      .from(agentQuestions)
      .where(eq(agentQuestions.id, questionId))
      .limit(1);
    const step = q?.steps.at(-1);
    if (q?.status !== 'open' || !step) return `the question is ${q?.status ?? 'gone'} now`;
    const answer = answerOfWords(step, message.text);
    if (!answer) {
      const options = isChoiceStep(step) ? step.options.map((o) => o.label).join(' | ') : '';
      return `the question is a choice, and the owner's words name none of its options (${options}); ask them to answer with one`;
    }
    // resolved where the answer is recorded; where he is no Forge account yet, it is kept (ISS-976)
    const questionProject = q.projectId ?? room.projectId;
    const { namespace } = await roomAuth(room);
    const owner = await resolveSpeaker(
      { source: 'rocketchat', namespace, externalId: ownerKey },
      questionProject,
    );
    if (!owner.linked) {
      await keepOwnerAnswer(room, thread, {
        questionId,
        questionProjectId: questionProject,
        round: step.round,
        message: message.id,
        ownerKey,
        answer,
      });
      return ownerSetupStep(questionProject);
    }
    const gap = await ownerRoleGap(owner.userId, questionProject);
    if (gap) return gap;
    try {
      await answerAs({
        questionId,
        answer,
        round: step.round,
        userId: owner.userId,
        via: 'assistant',
      });
      return null;
    } catch (err) {
      if (isRefusal(err)) return err.refusals.map((r) => r.detail).join('; ');
      logger.error(
        { err, roomId: room.id, questionId },
        'support: the owner answer was not recorded',
      );
      return `recording it failed (${err instanceof Error ? err.message : String(err)})`;
    }
  })();
  if (why === null) return;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: ask.conversationId,
    thread,
    kind: 'refused',
    actorKind: 'core',
    tool: ANSWER,
    output: { code: 'question_answer_unrecorded', questionId, why },
  });
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: ask.conversationId,
    thread,
    kind: 'message_in',
    actorKind: 'core',
    input: {
      note: `The owner's answer (message ${message.id}) was not recorded on Forge question ${questionId}: ${why}. Whoever asked still waits.`,
    },
    externalId: `owner-answer-unrecorded:${ask.id}:${message.id}`,
  });
}

async function writeOnIssue(
  room: RoomRow,
  thread: string,
  asked: AskInput,
  answer: string,
): Promise<void> {
  const link = await threadLink(room, thread);
  await postIssueNotice({
    issueId: asked.issueId as string,
    authorId: room.principalUserId,
    authorsWords: true,
    intent: 'note',
    body: await scrubbedForRoom(
      room,
      `The owner answered in the channel (${link}).\n\nAsked: ${asked.question}\n\nAnswer: ${answer}`,
    ),
  });
}

/** The question each message of these rows answers, by message id, for the header the session reads. */
export async function answersOf(
  room: RoomRow,
  rows: readonly ActionRow[],
): Promise<Map<string, string>> {
  const ids = rows.flatMap((r) => (r.externalId ? [r.externalId] : []));
  if (ids.length === 0) return new Map();
  const markers = await db
    .select({ input: supportActions.input })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.kind, 'routed'),
        eq(supportActions.tool, ANSWER),
      ),
    );
  const out = new Map<string, string>();
  for (const m of markers) {
    const i = m.input as { message?: string; question?: string };
    if (i.message && i.question && ids.includes(i.message)) out.set(i.message, i.question);
  }
  return out;
}
