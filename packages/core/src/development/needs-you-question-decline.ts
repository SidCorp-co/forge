// A round's own no is marked as its Decline; any other round gets the question door's decline.

import type { DecisionAnswer } from '@forge/contracts/needs-you-decisions';
import { isChoiceStep } from '../db/schema-questions.js';
import { DECLINE_OPTION_IDS, type OpenPersonQuestion } from '../questions/index.js';
import { answer, type DecisionBody, filled } from './needs-you-decision-builders.js';

const ANSWERS_MAX = 8;

export const QUESTION_DECLINE_ID = 'decline';

function ownNoOf(q: Pick<OpenPersonQuestion, 'originKind'>): readonly string[] {
  if (q.originKind === 'channel_gate') return ['return'];
  if (q.originKind === 'permission_prompt') return ['deny'];
  return DECLINE_OPTION_IDS;
}

export function withDecline<T extends DecisionBody>(
  d: T,
  q: Pick<OpenPersonQuestion, 'id' | 'current' | 'originKind'>,
): T {
  if (d.answers.some((a) => a.declines)) return d;
  // a recommended no stays the row's one-click approve
  const own = d.answers.find((a) => ownNoOf(q).includes(a.id) && !a.recommended);
  if (own) {
    return {
      ...d,
      answers: d.answers.map((a) => (a === own ? { ...a, declines: true, needsReason: true } : a)),
    };
  }
  if (q.originKind !== null) return d;
  const decline: DecisionAnswer = answer({
    id: QUESTION_DECLINE_ID,
    label: 'Decline',
    act: 'question.answer',
    path: filled('question.answer', { questionId: q.id }),
    body: { round: q.current.round, decline: true },
    needsReason: true,
    declines: true,
    effect: isChoiceStep(q.current)
      ? 'Answers none of the options; your reason goes to whoever asked.'
      : 'Answers nothing they asked for; your reason goes to whoever asked.',
  });
  const kept = d.answers.length < ANSWERS_MAX ? d.answers : keepRecommended(d.answers);
  return { ...d, answers: [...kept, decline] };
}

function keepRecommended(answers: readonly DecisionAnswer[]): DecisionAnswer[] {
  const head = answers.slice(0, ANSWERS_MAX - 1);
  const rec = answers.find((a) => a.recommended);
  if (!rec || head.includes(rec)) return head;
  return [...head.slice(0, ANSWERS_MAX - 2), rec];
}
