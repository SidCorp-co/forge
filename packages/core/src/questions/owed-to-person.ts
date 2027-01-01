import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions } from '../db/schema-questions.js';
import { citedPostAsksOf } from './cited-post-ask.js';
import { type QuestionFacts, questionFactsOf } from './open-facts.js';

export interface PersonOwedQuestion {
  readonly id: string;
  readonly on: string | null;
  readonly facts: QuestionFacts;
}

export async function questionsOwedToPerson(projectId: string): Promise<PersonOwedQuestion[]> {
  const rows = await db
    .select({
      id: agentQuestions.id,
      issueId: agentQuestions.issueId,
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
  const cited = await citedPostAsksOf(
    rows.filter((r) => facts.get(r.id) && !facts.get(r.id)?.asked).map((r) => r.id),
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
    if (!f) return [];
    const asked = f.asked ?? cited.get(r.id) ?? null;
    const posts =
      asked?.messageId && !f.posts.some((p) => p.messageId === asked.messageId)
        ? [
            ...f.posts,
            { at: asked.at, rid: asked.rid, thread: asked.thread, messageId: asked.messageId },
          ]
        : f.posts;
    return [
      {
        id: r.id,
        on: r.issueId ? (keys.get(r.issueId) ?? null) : null,
        facts: { ...f, asked, posts },
      },
    ];
  });
}
