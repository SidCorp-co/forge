// The source an agent's answer carries to a question that is a person's (ISS-1985). A person decided
// it in a room and the decision is on the record (`support/room-decisions.ts`); the item's master
// carries it here, and the answer records which decision it carried and who decided, so a reader sees
// a recorded decision carried, never a new one. Nothing is guessed: a decision that is not one of this
// project's, not recorded on the item the question stands on, or already replaced is refused by name.

import type { QuestionAbout } from '@forge/contracts/questions';
import { type CitedDecisionRow, citedDecision } from './ports.js';
import { refuseQuestion } from './write.js';

/** What an answer records of the decision it carried: the decision, who decided it, and where. */
export type AnswerSourceRecord = CitedDecisionRow;

const HOW =
  'the decision is one a master records in the room (`POST /api/projects/:id/support/room-decisions`) ' +
  'and lists with `GET /api/projects/:id/support/room-decisions?attachTo=ISS-n`';

/** The decision an answer cites, read for the item the question stands on; refused by name where it cannot be carried. */
export async function resolveAnswerSource(
  question: {
    projectId: string;
    issueId: string | null;
    feedbackId?: string | null | undefined;
    about?: QuestionAbout | null | undefined;
  },
  decisionId: string,
): Promise<AnswerSourceRecord> {
  const feedbackIds = [
    question.feedbackId ?? null,
    question.about?.kind === 'feedback' ? question.about.feedbackId : null,
  ].filter((id): id is string => id !== null);
  const cited = await citedDecision(question.projectId, decisionId, {
    issueId: question.issueId,
    feedbackIds,
  });
  if (cited.ok) return cited.decision;
  const who = cited.decision ? ` (decided by ${cited.decision.by})` : '';
  if (cited.why === 'unknown') {
    throw refuseQuestion(
      'QUESTION_SOURCE_UNKNOWN',
      `\`source.decision\` ${decisionId} is no recorded decision of this project; ${HOW}. Nothing was answered.`,
      '/source/decision',
    );
  }
  if (cited.why === 'superseded') {
    throw refuseQuestion(
      'QUESTION_SOURCE_SUPERSEDED',
      `decision ${decisionId}${who} was replaced by a later one; cite the decision that stands now. Nothing was answered.`,
      '/source/decision',
    );
  }
  throw refuseQuestion(
    'QUESTION_SOURCE_ELSEWHERE',
    `decision ${decisionId}${who} is recorded on another item than the one this question stands on; ${HOW}. Nothing was answered.`,
    '/source/decision',
  );
}
