import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions, type QuestionStep } from '../db/schema-questions.js';
import { type QuestionFacts, questionFactsOf } from './open-facts.js';

/** An open question a person owes, with the facts the master reads to tell a live wait from a stale or repeated one. */
export interface PersonOwedQuestion {
  readonly id: string;
  readonly on: string | null;
  readonly facts: QuestionFacts;
}

/**
 * Every open question of `projectId` blocked on a person (`human`), oldest first, with its facts (ISS-2228
 * criteria 1 and 2). Core posts none of them: the master reads the facts and asks the owner itself, or answers or
 * voids what is already answered, repeated or no owner's decision. Before, only the questions owed to agents
 * reached a master's line, so a person's open question stood on no one's.
 */
export async function questionsOwedToPerson(projectId: string): Promise<PersonOwedQuestion[]> {
  const rows = await db
    .select({
      id: agentQuestions.id,
      issueId: agentQuestions.issueId,
      step: sql<QuestionStep | null>`${agentQuestions.steps} -> -1`,
    })
    .from(agentQuestions)
    .where(
      and(
        eq(agentQuestions.projectId, projectId),
        eq(agentQuestions.status, 'open'),
        eq(agentQuestions.blockerKind, 'human'),
      ),
    )
    .orderBy(asc(agentQuestions.createdAt), asc(agentQuestions.id));
  if (rows.length === 0) return [];
  const facts = await questionFactsOf(
    projectId,
    rows.map((r) => r.id),
  );
  const keys = new Map<string, string>();
  if (rows.some((r) => r.issueId)) {
    const found = (await db.execute(sql`
      SELECT i.id, i.iss_seq, p.issue_prefix FROM issues i JOIN projects p ON p.id = i.project_id
       WHERE i.project_id = ${projectId} AND i.id IN (SELECT issue_id FROM agent_questions WHERE project_id = ${projectId} AND status = 'open' AND issue_id IS NOT NULL)
    `)) as unknown as Array<{ id: string; iss_seq: number; issue_prefix: string | null }>;
    for (const f of found)
      keys.set(String(f.id), `${f.issue_prefix ?? 'ISS'}-${Number(f.iss_seq)}`);
  }
  return rows.flatMap((r) => {
    const f = facts.get(r.id);
    return f ? [{ id: r.id, on: r.issueId ? (keys.get(r.issueId) ?? null) : null, facts: f }] : [];
  });
}
