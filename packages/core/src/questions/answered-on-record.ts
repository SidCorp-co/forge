// ISS-2395 c2: an open question the record answered elsewhere since it was asked is stale: listed so, put to nobody.

import { and, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions, type QuestionStep } from '../db/schema-questions.js';
import { reasonedDecisionsOn } from '../issues/index.js';
import { duplicatesOf, foldedWords } from './same-decision.js';

export interface AnsweredOnRecord {
  /** Another question of the same decision answered since, a decision on its issue naming it, or its issue ended. */
  by: 'question' | 'decision' | 'issue';
  ref: string;
  at: string;
}

export interface OpenOnRecord {
  id: string;
  createdAt: Date;
  words: string;
  issueId: string | null;
  issueKey: string | null;
  issueStatus: string | null;
  issueUpdatedAt: string | null;
}

const ENDED = new Set(['closed', 'dropped']);

const names = (text: string, id: string) => {
  const t = text.toLowerCase();
  return t.includes(id) || new RegExp(`\\b${id.slice(0, 8)}\\b`).test(t);
};

async function answeredSince(projectId: string, open: readonly OpenOnRecord[]) {
  const since = new Date(Math.min(...open.map((q) => q.createdAt.getTime())));
  const rows = await db
    .select({
      id: agentQuestions.id,
      createdAt: agentQuestions.createdAt,
      updatedAt: agentQuestions.updatedAt,
      step: sql<QuestionStep | null>`${agentQuestions.steps} -> -1`,
      issueKey: sql<
        string | null
      >`(select coalesce(p.issue_prefix, 'ISS') || '-' || i.iss_seq from issues i join projects p on p.id = i.project_id where i.id = ${agentQuestions.issueId})`,
    })
    .from(agentQuestions)
    .where(
      and(
        eq(agentQuestions.projectId, projectId),
        eq(agentQuestions.status, 'answered'),
        gte(agentQuestions.updatedAt, since),
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    words: foldedWords(r.step ?? undefined),
    issueKey: r.issueKey,
    answeredAt: new Date(r.step?.answeredAt ?? r.updatedAt),
  }));
}

/** Each open question the record already answers, and where; one decision's repeats share its record. */
export async function answeredOnRecordOf(
  projectId: string,
  open: readonly OpenOnRecord[],
  sameDecision: ReadonlyMap<string, string>,
): Promise<Map<string, AnsweredOnRecord>> {
  const out = new Map<string, AnsweredOnRecord>();
  if (open.length === 0) return out;
  const answered = await answeredSince(projectId, open);
  const linked = duplicatesOf([...open, ...answered]);
  const issueIds = [...new Set(open.flatMap((q) => (q.issueId ? [q.issueId] : [])))];
  const decisions = await reasonedDecisionsOn(issueIds);
  for (const q of open) {
    const root = linked.get(q.id) ?? q.id;
    const byQuestion = answered.find(
      (a) => (linked.get(a.id) ?? a.id) === root && a.answeredAt > q.createdAt,
    );
    const byDecision = decisions.find(
      (d) =>
        d.issueId === q.issueId &&
        d.at > q.createdAt &&
        !d.until &&
        !d.condition &&
        !d.askedOutside &&
        names([d.decision ?? '', d.why].join('\n'), q.id),
    );
    if (q.issueStatus && ENDED.has(q.issueStatus) && q.issueKey)
      out.set(q.id, { by: 'issue', ref: q.issueKey, at: q.issueUpdatedAt ?? '' });
    else if (byDecision)
      out.set(q.id, { by: 'decision', ref: byDecision.id, at: byDecision.at.toISOString() });
    else if (byQuestion)
      out.set(q.id, {
        by: 'question',
        ref: byQuestion.id,
        at: byQuestion.answeredAt.toISOString(),
      });
  }
  for (const q of open) {
    if (out.has(q.id)) continue;
    const root = sameDecision.get(q.id) ?? q.id;
    const member = open.find((o) => (sameDecision.get(o.id) ?? o.id) === root && out.has(o.id));
    const record = member && out.get(member.id);
    if (record) out.set(q.id, record);
  }
  return out;
}
