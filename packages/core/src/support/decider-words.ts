// The decider's own words where they pick none of a question's options (ISS-2282, ISS-2217 c2): the
// room agent cites their message, and the words are recorded as a decision for that question, which
// is the evidence an answer outside the options carries (`questions/answer-source.ts`).

import { isStewardDecisionQuestion } from '@forge/contracts/steward';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { agentQuestions, isChoiceStep, type QuestionStep } from '../db/schema-questions.js';
import { supportRoomDecisions } from '../db/schema-support-decisions.js';

/** Whether a round takes words outside its options: gates, permission prompts and steward decisions take a listed one. */
export function takesWordsOutside(step: QuestionStep, originKind: string | undefined): boolean {
  return (
    isChoiceStep(step) &&
    originKind !== 'channel_gate' &&
    originKind !== 'permission_prompt' &&
    !isStewardDecisionQuestion(step.options)
  );
}

export async function recordDecidersWords(args: {
  questionId: string;
  round: number;
  userId: string;
  words: string;
  messageRef: string;
}) {
  const [q] = await db
    .select()
    .from(agentQuestions)
    .where(eq(agentQuestions.id, args.questionId))
    .limit(1);
  if (!q) throw new Error(`question ${args.questionId} is gone; its decider's words have no home`);
  const [person] = await db
    .select({ name: users.displayName, email: users.email })
    .from(users)
    .where(eq(users.id, args.userId))
    .limit(1);
  const by = person?.name ?? person?.email ?? args.userId;
  const feedbackId = q.issueId
    ? null
    : (q.feedbackId ?? (q.about?.kind === 'feedback' ? q.about.feedbackId : null));
  const requirementId =
    q.issueId || feedbackId
      ? null
      : (q.requirementId ?? (q.about?.kind === 'requirement' ? q.about.requirementId : null));
  const [row] = await db
    .insert(supportRoomDecisions)
    .values({
      projectId: q.projectId,
      issueId: q.issueId,
      feedbackId,
      requirementId,
      key: `answer-${args.questionId.slice(0, 8)}-${args.round}`,
      value: args.words,
      decidedBy: by,
      messageRef: args.messageRef,
      questionId: q.id,
      recordedBy: args.userId,
    })
    .returning();
  if (!row) throw new Error(`the words answering question ${q.id} were not recorded`);
  return { id: row.id, key: row.key, value: row.value, by, message: row.messageRef };
}
