import type { AnswerResume } from '@forge/contracts/questions';
import { agrees } from '../lib/plural.js';

/** A question answered since the master's last pass, and what the answer did to the park it stopped. */
export interface AnswerOwed {
  issueKey: string;
  questionId: string;
  outcome: AnswerResume | null;
}

// The answered-since-your-last-pass line of a master's nudge, split out of `owed.ts` to hold its length.

/** What an answer did to the park it stopped, as the nudge says it. */
function outcomeOf(outcome: AnswerResume | null): string {
  if (!outcome) return 'not acted on yet';
  switch (outcome.kind) {
    case 'resumed':
      return `moved back to \`${outcome.to}\``;
    case 'sent_to_run':
      return 'sent to the run that asked';
    case 'box_reads':
      return 'read back by the box that asked';
    case 'other_question':
      return `still parked: another question is open (${outcome.questionIds.join(', ')})`;
    case 'held':
      return 'still parked: the answer says the issue still waits';
    case 'no_left_status':
      return 'still parked: the park recorded no status to return to, so it is moved by hand';
    case 'staged':
      return 'still parked: this project stages answers, so it is moved by hand';
    case 'refused':
      return `still parked: the move back was refused ${outcome.code}`;
  }
}

export function answersLine(answers: AnswerOwed[]): string {
  if (answers.length === 0) return '';
  const keys = answers.map(
    (a) => `${a.issueKey} question ${a.questionId}: ${outcomeOf(a.outcome)}`,
  );
  return ` ${answers.length} park question${agrees(answers.length, ' was', 's were')} answered since your last pass (${keys.join('; ')}): an answered question is no longer owed by a person, so read each answer (\`forge-runner api questions/<questionId>\`, or the \`answer\` record on \`forge-runner api issues/<id>/events\`) and act on what it says.`;
}
