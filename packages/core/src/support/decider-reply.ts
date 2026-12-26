// A decider's reply in the thread (ISS-2112) or the direct message (ISS-1978) a product question was put to them in is its answer.

import { HTTPException } from 'hono/http-exception';
import { isChoiceStep } from '../db/schema-questions.js';
import type { RocketChatIncomingMessage } from '../integrations/rocketchat/index.js';
import { logger } from '../lib/logger.js';
import {
  answerAs,
  openQuestionsOfDm,
  openQuestionsOfThread,
  type ThreadQuestion,
} from '../questions/index.js';
import { chatIdsOf } from './product-decider-delivery.js';
import { heldRoomsOfProject } from './rooms.js';
import { roomAuth } from './thread.js';

type Given = Parameters<typeof answerAs>[0]['answer'];

export function givenOf(
  question: ThreadQuestion,
  text: string,
): { given: Given; round: number } | null {
  const step = question.steps.at(-1);
  const words = text.trim();
  if (!step || !words) return null;
  if (isChoiceStep(step)) {
    const hit = step.options.find(
      (o) => o.id === words || o.label.trim().toLowerCase() === words.toLowerCase(),
    );
    if (hit) return { given: { kind: 'option', optionId: hit.id }, round: step.round };
  }
  return { given: { kind: 'text', text: words }, round: step.round };
}

export async function takeDeciderReply(m: RocketChatIncomingMessage): Promise<boolean> {
  if (m.isSystem) return false;
  if (m.tmid) {
    const open = await openQuestionsOfThread(m.rid, m.tmid);
    const room = open[0]
      ? (await heldRoomsOfProject(open[0].projectId)).find((r) => r.rid === m.rid)
      : undefined;
    if (room && (await takeAnswer(open, [(await roomAuth(room)).namespace], m))) return true;
  }
  const direct = await openQuestionsOfDm(m.rid);
  if (!direct[0]) return false;
  const namespaces = new Set<string>();
  for (const room of await heldRoomsOfProject(direct[0].projectId)) {
    namespaces.add((await roomAuth(room)).namespace);
  }
  return takeAnswer(direct, [...namespaces], m);
}

/** The one open question of `open` whose decider wrote `m`, answered with its words; false where none or several are theirs. */
async function takeAnswer(
  open: readonly ThreadQuestion[],
  namespaces: readonly string[],
  m: RocketChatIncomingMessage,
): Promise<boolean> {
  const mine: ThreadQuestion[] = [];
  for (const q of open) {
    for (const namespace of namespaces) {
      if ((await chatIdsOf(q.askedOf, q.projectId, namespace)).includes(m.userId)) {
        mine.push(q);
        break;
      }
    }
  }
  const [question] = mine;
  if (!question) return false;
  if (mine.length > 1) {
    logger.warn(
      { rid: m.rid, questions: mine.map((q) => q.id) },
      'support: a decider reply fits several open questions; none was answered',
    );
    return false;
  }
  const taken = givenOf(question, m.text);
  if (!taken) return false;
  try {
    await answerAs({
      questionId: question.id,
      answer: taken.given,
      round: taken.round,
      userId: question.askedOf,
      via: 'assistant',
    });
  } catch (err) {
    if (!(err instanceof HTTPException)) throw err;
    logger.warn(
      { questionId: question.id, reason: err.message },
      'support: a decider reply was not taken as the answer',
    );
    return false;
  }
  return true;
}
