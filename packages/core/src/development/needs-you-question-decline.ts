// The Decline every question's decision offers (ISS-2174, REQ-48 BC-11): the answer that says no,
// asking why. A round that already offers its own no (a steward drop or withdraw, a channel gate's
// return, a relayed prompt's deny) has that marked; any other round gets the question door's decline,
// which answers none of its options and records the person's reason (`questions/answer.ts`).

import type { DecisionAnswer } from '@forge/contracts/needs-you-decisions';
import { isChoiceStep } from '../db/schema-questions.js';
import { DECLINE_OPTION_IDS, type OpenPersonQuestion } from '../questions/index.js';
import { answer, type DecisionBody, filled } from './needs-you-decision-builders.js';

const ANSWERS_MAX = 8;

/** The id of the question door's own decline, beside a round's options. */
export const QUESTION_DECLINE_ID = 'decline';

/** The option ids a round already says no with, by where it came from. */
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
  // a recommended no stays the row's one-click approve (REQ-68 BC-2, the day-14 proposal)
  const own = d.answers.find((a) => ownNoOf(q).includes(a.id) && !a.recommended);
  if (own) {
    return {
      ...d,
      answers: d.answers.map((a) => (a === own ? { ...a, declines: true, needsReason: true } : a)),
    };
  }
  // a gate or a prompt that offers no no of its own is left as built: its door takes no decline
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

/** The first seven answers, the recommended one kept where it stood past them. */
function keepRecommended(answers: readonly DecisionAnswer[]): DecisionAnswer[] {
  const head = answers.slice(0, ANSWERS_MAX - 1);
  const rec = answers.find((a) => a.recommended);
  if (!rec || head.includes(rec)) return head;
  return [...head.slice(0, ANSWERS_MAX - 2), rec];
}
