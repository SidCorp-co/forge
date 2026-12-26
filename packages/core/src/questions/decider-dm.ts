import { and, eq, isNotNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions } from '../db/schema-questions.js';

export async function recordDeciderDm(questionId: string, rid: string | null): Promise<void> {
  await db
    .update(agentQuestions)
    .set({ deciderDmRid: rid })
    .where(eq(agentQuestions.id, questionId));
}

export interface DmQuestion {
  id: string;
  projectId: string;
  askedOf: string;
  steps: (typeof agentQuestions.$inferSelect)['steps'];
}

/** The open questions put to their decider in direct room `rid`, newest first. */
export async function openQuestionsOfDm(rid: string): Promise<DmQuestion[]> {
  const rows = await db
    .select({
      id: agentQuestions.id,
      projectId: agentQuestions.projectId,
      askedOf: agentQuestions.askedOfUserId,
      steps: agentQuestions.steps,
    })
    .from(agentQuestions)
    .where(
      and(
        eq(agentQuestions.deciderDmRid, rid),
        eq(agentQuestions.status, 'open'),
        isNotNull(agentQuestions.askedOfUserId),
      ),
    )
    .orderBy(agentQuestions.createdAt);
  return rows.reverse().flatMap((r) => (r.askedOf ? [{ ...r, askedOf: r.askedOf }] : []));
}
