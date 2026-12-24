// A decider's reply in the thread a product question was put to them in is its answer where one question
// waits on them (ISS-2112); where several do, the message goes to the room's receiver, which records each it answers.

import { HTTPException } from 'hono/http-exception';
import { isChoiceStep } from '../db/schema-questions.js';
import type { RocketChatIncomingMessage } from '../integrations/rocketchat/index.js';
import { logger } from '../lib/logger.js';
import { answerAs, openQuestionsOfThread, type ThreadQuestion } from '../questions/index.js';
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
  // several questions of one decider in a thread: their post may answer any of them, so the room's
  // receiver reads it with the open questions listed (`decider-open-note.ts`); core says nothing
  if (mine.length > 1) return false;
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
    // the door refused the reading: core says nothing to the person, the receiver reads the message
    logger.warn({ questionId: question.id, reason: err.message }, 'support: a decider reply was not taken as the answer');
    return false;
  }
  return true;
}
