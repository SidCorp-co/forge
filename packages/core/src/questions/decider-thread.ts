import { and, eq, isNotNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions } from '../db/schema-questions.js';

/** Remember the room thread a product question was put to its decider in, so their reply there answers it. */
export async function recordDeciderThread(
  questionId: string,
  at: { rid: string; tmid: string } | null,
): Promise<void> {
  await db
    .update(agentQuestions)
    .set({ deciderThreadRid: at?.rid ?? null, deciderThreadTmid: at?.tmid ?? null })
    .where(eq(agentQuestions.id, questionId));
}

export interface ThreadQuestion {
  id: string;
  projectId: string;
  askedOf: string;
  steps: (typeof agentQuestions.$inferSelect)['steps'];
}

/** The open questions put to their decider in thread `tmid` of room `rid`, oldest first. */
export async function openQuestionsOfThread(rid: string, tmid: string): Promise<ThreadQuestion[]> {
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
        eq(agentQuestions.deciderThreadRid, rid),
        eq(agentQuestions.deciderThreadTmid, tmid),
        eq(agentQuestions.status, 'open'),
        isNotNull(agentQuestions.askedOfUserId),
      ),
    )
    .orderBy(agentQuestions.createdAt);
  return rows.flatMap((r) => (r.askedOf ? [{ ...r, askedOf: r.askedOf }] : []));
}
