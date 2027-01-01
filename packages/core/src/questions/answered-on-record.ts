// An open question the record answered elsewhere since it was asked is stale: listed so, put to nobody.

import { ISSUE_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import { and, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions, type QuestionStep } from '../db/schema-questions.js';
import { reasonedDecisionsOn } from '../issues/index.js';
import { duplicatesOf, foldedWords } from './same-decision.js';

export interface AnsweredOnRecord {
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
  /** A choice question's option labels: a decision naming one answers it. */
  options?: readonly string[];
}

const ENDED: ReadonlySet<string> = new Set(ISSUE_TERMINAL_STATUSES);

const names = (text: string, id: string) => {
  const t = text.toLowerCase();
  return t.includes(id) || new RegExp(`\\b${id.slice(0, 8)}\\b`).test(t);
};

// ISS-2395 c17 (FB-1913): a decision that names the question only to say it still waits (needs_info on
// the owner, do not ask again) restates the wait and answers nothing
const RESTATES_WAIT =
  /\b(?:waits?|waiting|held|holds?|stays?|remains?)\s+(?:on|for|in|open)\b|\bneeds_info\b|\b(?:do\s+not|don't|never)\s+(?:re-?)?ask\b/i;

function answers(text: string, q: OpenOnRecord): boolean {
  const said = text.toLowerCase();
  if ((q.options ?? []).some((o) => o.trim().length > 2 && said.includes(o.trim().toLowerCase())))
    return true;
  return !RESTATES_WAIT.test(text);
}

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
        names([d.decision ?? '', d.why].join('\n'), q.id) &&
        answers([d.decision ?? '', d.why].join('\n'), q),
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
