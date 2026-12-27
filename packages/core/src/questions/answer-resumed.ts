// The answer's response names what the answer did to its issue (ISS-2153): the resume runs before
// the response returns, so a refused one is read at its top level, not only inside the round.

import type { QuestionStep } from '../db/schema-questions.js';
import { logger } from '../lib/logger.js';
import { resumeAnswered } from './ports.js';
import { answeredBody } from './write.js';

export async function withResumeOutcome<
  T extends { id: string; issueId: string | null; status: string; steps: QuestionStep[] },
>(answered: T) {
  if (answered.status !== 'answered' || !answered.issueId) return answered;
  const round = answered.steps.at(-1);
  if (!round?.answeredBy) return answered;
  try {
    const resume = await resumeAnswered({
      issueId: answered.issueId,
      questionId: answered.id,
      body: answeredBody(round),
      answeredBy: round.answeredBy,
    });
    return resume ? { ...answered, resume } : answered;
  } catch (err) {
    // the answer is committed and the outbox resumes it again, so the response still says it was taken
    logger.error({ err, questionId: answered.id }, 'questions: resuming on an answer failed');
    return answered;
  }
}
