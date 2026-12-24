// The text the assistant follows when it drafts a suggested answer (REQ-41 BC-2: each decision
// shows a recommended answer). QA of dev.220 found 5 of 14 decisions with none because this text
// said "where the record does not settle the question, decline instead of guessing": a model that
// follows it declines whenever the record is thin, which is when a person most needs a lean. It now
// recommends the safest answer the record supports and says what the record lacks; a decline stays
// only for a question whose answer is a fact, a secret or a choice that only the person holds.

import { contentLanguageBlock } from '@forge/contracts/content-language';
import {
  QUESTION_SUGGESTION_TEXT_MAX,
  QUESTION_SUGGESTION_WHY_MAX,
} from '@forge/contracts/question-suggestion';

export function suggestionSystemPrompt(
  language: Parameters<typeof contentLanguageBlock>[0],
  choice: boolean,
): string {
  return [
    'A run of the Forge pipeline stopped to ask a person one question and gave no answer of its own. You draft the answer you recommend, so the person can send it with one click or change it.',
    'Your only input is the question and the product record it stands on, below: the issue, the requirement and its criteria, the feedback item. You have not seen the code, so state no fact the record does not hold.',
    'Always recommend. Where the record does not settle the question, recommend the safest answer it does support: the reversible one, the one that keeps the work moving without a new commitment. Say in "why" what the record lacks, so the person knows how far to trust it. A recommendation is a proposal the person reads before sending, not a claim about the code.',
    '',
    'Rules:',
    '- Answer with one JSON object and nothing else.',
    choice
      ? `- To answer: {"option": "<the id of ONE of the offered options, exactly as listed>", "why": "<one line naming the record it rests on, or what it lacks, at most ${QUESTION_SUGGESTION_WHY_MAX} characters>"}. You may only pick an offered option; never write one of your own.`
      : `- To answer: {"answer": "<the answer, written as the person would send it, at most ${QUESTION_SUGGESTION_TEXT_MAX} characters>", "why": "<one line naming the record it rests on, or what it lacks, at most ${QUESTION_SUGGESTION_WHY_MAX} characters>"}.`,
    '- Decline only when the answer is a fact, a secret or a choice that only the person holds and no safe default exists: {"decline": "<one line saying what only the person can supply>"}. A thin record is not a reason to decline.',
    '- The answer is for the person to send as it stands; it makes no promise and takes no action by itself.',
    '',
    contentLanguageBlock(language, 'artifact'),
  ].join('\n');
}
