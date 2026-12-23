// The owner's answer to an ask posted in the project's technical channel (ISS-1246; REQ-77 BC-12):
// the project's thread of the shared operations room, never his direct message with the bot (ISS-1623,
// owner ruling 2026-12-06). The session settles an ask from his message through `owner-settle.ts` (ISS-2111: core no longer
// routes his reply to an ask by its reply line); `answerAsk` writes the answer on the asking thread, the issue and
// the Forge question the ask named (ISS-871).

import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { resolveSpeaker } from '../assistant/index.js';
import { postIssueNotice } from '../comments/index.js';
import { appendMessagesIn } from '../conversations/index.js';
import { db } from '../db/client.js';
import { agentQuestions, isChoiceStep, type QuestionStep } from '../db/schema-questions.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { isRefusal } from '../lib/refusal.js';
import { answerAs } from '../questions/index.js';
import type { RecordedImage } from './images.js';
import { keepOwnerAnswer, ownerRoleGap, ownerSetupStep } from './kept-answers.js';
import { ASK, type AskedAt, type AskInput } from './owner-ask.js';
import { answerCase, answeredInForge } from './owner-ask-case.js';
import { threadLink } from './record.js';
import { type ActionRow, insertAction, type RoomRow } from './store.js';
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

/** The Forge questions `asks` name that no longer wait: answered, void or otherwise not open (ISS-1623). */
async function closedQuestionsOf(asks: readonly ActionRow[]): Promise<Set<string>> {
  const ids = [
    ...new Set(
      asks.flatMap((a) =>
        (a.input as AskInput).questionId ? [(a.input as AskInput).questionId as string] : [],
      ),
    ),
  ];
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: agentQuestions.id })
    .from(agentQuestions)
    .where(and(inArray(agentQuestions.id, ids), ne(agentQuestions.status, 'open')));
  return new Set(rows.map((r) => r.id));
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
  const closed = await closedQuestionsOf(asks);
  return asks.filter(
    (a) =>
      !answered.has(a.id) &&
      !inForge.has(a.id) &&
      !closed.has((a.input as AskInput).questionId ?? '') &&
      !settled.has(`${a.roomId}:${(a.input as AskInput).questionId}`),
  );
}

/**
 * The owner's message answers one ask: it reaches the asker's thread as his message, marked the
 * answer to that question, and is written on the issue and the Forge question the ask named. A
 * message already taken there (a redelivered frame) answers nothing again.
 */
export async function answerAsk(
  room: RoomRow,
  ask: ActionRow,
  message: { id: string; text: string; images?: RecordedImage[] },
  author: { key: string; label: string | null },
): Promise<{ taken: boolean; unrecorded: string[] }> {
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
  if (!taken) return { taken: false, unrecorded: [] };
  const unrecorded: string[] = [];
  if (asked.caseId) {
    const why = await answerCase(room, ask, asked.caseId, message, author.key);
    if (why) unrecorded.push(why);
  }
  if (asked.questionId) {
    const why = await answerForgeQuestion(room, thread, ask, asked.questionId, message, author.key);
    if (why) unrecorded.push(why);
  }
  if (!asked.issueId) return { taken: true, unrecorded };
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
  return { taken: true, unrecorded };
}

/** What a Forge question's round takes from the owner's words: the text, or the option they name. */
/** The words of a reply without the permalink of the line it quotes, which the chat server appends. */
const withoutQuote = (words: string) => words.replace(/\S*\?msg=[A-Za-z0-9]+\S*/g, '').trim();

function answerOfWords(
  step: QuestionStep,
  words: string,
): { kind: 'text'; text: string } | { kind: 'option'; optionId: string } | null {
  const plain = withoutQuote(words);
  if (!isChoiceStep(step)) return { kind: 'text', text: plain };
  const said = plain.toLowerCase();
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
): Promise<string | null> {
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
  if (why === null) return null;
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
  return why;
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
