// A decider's reply in the thread a product question was put to them in is its answer (ISS-2112).

import { HTTPException } from 'hono/http-exception';
import { isChoiceStep } from '../db/schema-questions.js';
import type { RocketChatIncomingMessage } from '../integrations/rocketchat/index.js';
import { logger } from '../lib/logger.js';
import { answerAs, openQuestionsOfThread, type ThreadQuestion } from '../questions/index.js';
import { chatIdsOf } from './product-decider-delivery.js';
import { heldRoomsOfProject } from './rooms.js';
import { postTo } from './technical-channel.js';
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
  if (!m.tmid || m.isSystem) return false;
  const open = await openQuestionsOfThread(m.rid, m.tmid);
  if (open.length === 0) return false;
  const [first] = open;
  if (!first) return false;
  const room = (await heldRoomsOfProject(first.projectId)).find((r) => r.rid === m.rid);
  if (!room) return false;
  const { namespace } = await roomAuth(room);
  const mine: ThreadQuestion[] = [];
  for (const q of open) {
    if ((await chatIdsOf(q.askedOf, q.projectId, namespace)).includes(m.userId)) mine.push(q);
  }
  const [question] = mine;
  if (!question) return false;
  const tell = (line: string) =>
    postTo(room, { kind: 'thread', room, thread: m.tmid as string }, line).catch((err) =>
      logger.warn({ err, questionId: question.id }, 'support: a decider reply was not answered'),
    );
  if (mine.length > 1) {
    await tell(
      `${mine.length} product questions wait on you in this thread, so this reply answered none of them: answer each in Forge, or ask them one at a time`,
    );
    return true;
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
    await tell(`this reply was not recorded as the answer: ${err.message}`);
  }
  return true;
}
