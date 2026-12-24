// A post that names the open Forge question a person's message answers (ISS-2229): the question asked in Forge and the
// same matter asked in chat are one ask, and the person's word in chat settles it. The master names the question
// (`settles`) beside the message(s) it answers (`answers`); core records the answer as the person who wrote it, from
// their own message, and the question closes with that message on the record. Idempotent: a question already answered is
// left as it stands. Core words nothing to the person, and it chooses nothing: the master names question and option.

import { and, eq, inArray } from 'drizzle-orm';
import { resolveSpeaker } from '../assistant/index.js';
import { db } from '../db/client.js';
import { agentQuestions, isChoiceStep } from '../db/schema-questions.js';
import { supportActions } from '../db/schema-support.js';
import { logger } from '../lib/logger.js';
import { isRefusal } from '../lib/refusal.js';
import { answerAs } from '../questions/index.js';
import { keepOwnerAnswer, ownerRoleGap, ownerSetupStep } from './kept-answers.js';
import { no, type Outcome } from './outcome.js';
import { roomById } from './store.js';
import { roomAuth } from './thread.js';

interface Settles {
  question: string;
  option?: string | undefined;
}

/**
 * Settle the named question by the cited message of a person (`write: false` only checks what the call could refuse). `{ settled }` is where the question now stands: `answered`
 * (by this call), `already` (answered earlier, nothing written) or `kept` (the person's chat account is no Forge account
 * yet; the answer is kept and recorded once it is). A refusal names what to fix, and nothing was written.
 */
export async function settleQuestion(
  projectId: string,
  answers: readonly string[] | undefined,
  settles: Settles,
  write = true,
): Promise<Outcome<{ settled: 'answered' | 'already' | 'kept'; question: string; note?: string }>> {
  if (!answers || answers.length === 0)
    return no(
      'SUPPORT_SETTLES_NEEDS_ANSWERS',
      '/answers',
      '`settles` is the question a person’s message answers, so `answers` must name that message (its id, as the owed line showed it). Nothing was posted or recorded.',
    );
  const [q] = await db
    .select({
      status: agentQuestions.status,
      steps: agentQuestions.steps,
      projectId: agentQuestions.projectId,
    })
    .from(agentQuestions)
    .where(eq(agentQuestions.id, settles.question))
    .limit(1);
  if (!q || q.projectId !== projectId)
    return no(
      'SUPPORT_SETTLES_QUESTION_UNKNOWN',
      '/settles/question',
      `${settles.question} is no Forge question of this project. Nothing was posted or recorded.`,
    );
  if (q.status === 'answered')
    return { ok: true, value: { settled: 'already', question: settles.question } };
  const step = q.steps.at(-1);
  if (q.status !== 'open' || !step)
    return no(
      'SUPPORT_SETTLES_QUESTION_NOT_OPEN',
      '/settles/question',
      `the question is ${q.status}, so no message can settle it. Nothing was posted or recorded.`,
    );
  const messages = await db
    .select()
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.id, [...answers]),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
      ),
    );
  const message = messages.find((m) => m.actorKey);
  if (!message?.actorKey)
    return no(
      'SUPPORT_SETTLES_MESSAGE_UNKNOWN',
      '/answers',
      'none of the ids in `answers` is a person’s message of a room, so there is no word to record as the answer. Nothing was posted or recorded.',
    );
  const words = String((message.input as { text?: unknown } | null)?.text ?? '').trim();
  let answer: { kind: 'text'; text: string } | { kind: 'option'; optionId: string };
  if (isChoiceStep(step)) {
    const option = step.options.find((o) => o.id === settles.option);
    if (!option)
      return no(
        'SUPPORT_SETTLES_OPTION_REQUIRED',
        '/settles/option',
        `the question is a choice: name \`option\`, one of ${step.options.map((o) => `${o.id} (${o.label})`).join(', ')}. Nothing was posted or recorded.`,
      );
    answer = { kind: 'option', optionId: option.id };
  } else {
    if (!words)
      return no(
        'SUPPORT_SETTLES_MESSAGE_EMPTY',
        '/answers',
        'the cited message carries no words to record as the answer. Nothing was posted or recorded.',
      );
    answer = { kind: 'text', text: words };
  }
  // the preflight stops here: every refusal above is the caller's to fix before anything is posted
  if (!write) return { ok: true, value: { settled: 'already', question: settles.question } };
  const room = await roomById(message.roomId);
  if (!room)
    return no('SUPPORT_SETTLES_MESSAGE_UNKNOWN', '/answers', 'the cited message’s room is gone.');
  const { namespace } = await roomAuth(room);
  const person = await resolveSpeaker(
    { source: 'rocketchat', namespace, externalId: message.actorKey },
    projectId,
  );
  if (!person.linked) {
    await keepOwnerAnswer(room, message.thread, {
      questionId: settles.question,
      questionProjectId: projectId,
      round: step.round,
      message: message.id,
      ownerKey: message.actorKey,
      answer,
    });
    return {
      ok: true,
      value: {
        settled: 'kept',
        question: settles.question,
        note: `${await ownerSetupStep(projectId)} The question stays open until then.`,
      },
    };
  }
  const gap = await ownerRoleGap(person.userId, projectId);
  if (gap) return no('SUPPORT_SETTLES_ROLE_GAP', '/answers', gap);
  try {
    await answerAs({
      questionId: settles.question,
      answer,
      round: step.round,
      userId: person.userId,
      via: 'assistant',
    });
  } catch (err) {
    if (isRefusal(err))
      return {
        ok: false,
        refusals: err.refusals.map((r) => ({
          code: r.code,
          path: '/settles',
          detail: `${r.detail} Nothing was posted.`,
        })) as never,
      };
    logger.error(
      { err, questionId: settles.question },
      'support: a post could not settle its question',
    );
    throw err;
  }
  logger.info(
    { questionId: settles.question, messageId: message.id },
    'support: a master post settled the Forge question the person’s message answered',
  );
  return { ok: true, value: { settled: 'answered', question: settles.question } };
}

/** The post's result carrying where its `settles` stands: recorded now, or why it was not (the post itself stands). */
export async function settledOnto<
  T extends { note?: string; settled?: 'answered' | 'already' | 'kept' },
>(
  projectId: string,
  input: { answers?: readonly string[] | undefined; settles?: Settles | undefined },
  posted: Outcome<T>,
): Promise<Outcome<T>> {
  if (!input.settles || !posted.ok) return posted;
  const done = await settleQuestion(projectId, input.answers, input.settles);
  if (!done.ok)
    return {
      ok: true,
      value: {
        ...posted.value,
        note: `The post went out, but the question was not settled: ${done.refusals.map((r) => r.detail).join('; ')}`,
      },
    };
  return {
    ok: true,
    value: {
      ...posted.value,
      settled: done.value.settled,
      ...(done.value.note ? { note: done.value.note } : {}),
    },
  };
}
