import { recordAction } from '@forge/contracts/record-events';
import { and, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions } from '../db/schema-questions.js';
import { citedChatIds } from '../lib/chat-ids.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { blockedByUnsettledSql } from './blocked-by.js';
import { citedCaseMessages, citesHeldCaseAsk } from './case-ask-cited.js';
import { activeIssuePrefix } from './issue-prefix-read.js';
import { personNamedBy } from './park-owed.js';
import { projectPeopleOf } from './project-people.js';
import { type ReasonedDecision, reasonedDecisionsOn } from './record-events/decision-read.js';
import { roomNameIn } from './room-name.js';
import { namesWhatItWaitsOn } from './stale.js';

export const UNASKED_MASTER_HOURS = 2;
/** Hours after which the owner is told. */
export const UNASKED_OWNER_HOURS = 12;
export const UNASKED_RULE = 'person-wait-unasked';

const LIVE_STATUSES = [
  'open',
  'reopen',
  'in_progress',
  'approved',
  'needs_info',
  'on_hold',
] as const;

export interface UnaskedWait {
  projectId: string;
  issueId: string;
  key: string;
  status: string;
  who: string;
  since: string;
  hours: number;
  stage: 'master' | 'owner';
  rule: typeof UNASKED_RULE;
}

export interface PersonQuestion {
  createdAt: Date;
  status: string;
}

export const unaskedStageOf = (hours: number): 'master' | 'owner' | null =>
  hours >= UNASKED_OWNER_HOURS ? 'owner' : hours >= UNASKED_MASTER_HOURS ? 'master' : null;

export function waitingOnWho(text: string, people: readonly string[]): string {
  return (
    personNamedBy(text, people) ??
    roomNameIn(text) ??
    (/\bowner\b/i.test(text) ? 'the owner' : 'a person')
  );
}

const hoursSince = (at: Date, now: Date) => Math.floor((now.getTime() - at.getTime()) / 3_600_000);

/** A decision citing a chat message id names the ask, whichever seat sent it, a DM included (c34, c127); a word is no id. */
const citesAnAsk = (words: string) =>
  citedChatIds(words).some((id) => /\d/.test(id) || (/[a-z]/.test(id) && /[A-Z]/.test(id)));

const wordsOf = (d: Pick<ReasonedDecision, 'decision' | 'why' | 'condition'>) =>
  `${d.decision ?? ''} ${d.why} ${d.condition ?? ''}`;

export function unaskedWaitOf(input: {
  latest: Pick<ReasonedDecision, 'at' | 'decision' | 'why' | 'condition' | 'askedOutside'>;
  questions: readonly PersonQuestion[];
  people: readonly string[];
  now: Date;
  /** When the row entered its status: the hours it reports are read from here, the stage from the decision. */
  statusSince?: Date;
  /** The decision cites a case message held in a case of the row's project (c51). */
  caseAskCited?: boolean;
}): { who: string; hours: number; stage: 'master' | 'owner' } | null {
  const { latest, questions, people, now } = input;
  const words = wordsOf(latest);
  if (latest.askedOutside || input.caseAskCited || citesAnAsk(words)) return null;
  if (
    !namesWhatItWaitsOn({ condition: null, decision: latest.decision, why: words.trim() }, people)
  ) {
    return null;
  }
  const delivered = questions.some(
    (q) => q.status === 'open' || (q.status === 'answered' && q.createdAt >= latest.at),
  );
  if (delivered) return null;
  const stage = unaskedStageOf(hoursSince(latest.at, now));
  if (!stage) return null;
  return {
    who: waitingOnWho(words, people),
    hours: hoursSince(input.statusSince ?? latest.at, now),
    stage,
  };
}

export async function unaskedPersonWaitsOf(
  projectId: string | null,
  now: Date = new Date(),
): Promise<UnaskedWait[]> {
  const statuses = sql.join(
    LIVE_STATUSES.map((s) => sql`${s}`),
    sql`, `,
  );
  const rows = (await db.execute(sql`
    SELECT i.id::text AS id, i.project_id::text AS project_id, i.iss_seq, i.status,
           coalesce((SELECT max(kt.created_at) FROM kernel_transitions kt
                      WHERE kt.entity = 'issue' AND kt.entity_id = i.id AND kt.to_status = i.status),
                    i.created_at) AS status_since
      FROM issues i
      JOIN projects p ON p.id = i.project_id AND p.archived_at IS NULL
     WHERE ${projectId === null ? sql`true` : sql`i.project_id = ${projectId}::uuid`}
       AND i.archived_at IS NULL
       AND i.status IN (${statuses})
       AND EXISTS (SELECT 1 FROM activity_log a
                    WHERE a.issue_id = i.id AND a.action = ${recordAction('decision')})
       AND NOT ${blockedByUnsettledSql({ issueId: sql`i.id`, projectId: sql`i.project_id` })}
  `)) as unknown as Array<{
    id: string;
    project_id: string;
    iss_seq: number;
    status: string;
    status_since: string;
  }>;
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const latest = new Map<string, ReasonedDecision>();
  for (const d of await reasonedDecisionsOn(ids))
    if (!latest.has(d.issueId)) latest.set(d.issueId, d);
  const asked = await db
    .select({
      issueId: agentQuestions.issueId,
      createdAt: agentQuestions.createdAt,
      status: agentQuestions.status,
    })
    .from(agentQuestions)
    .where(
      and(
        inArray(agentQuestions.issueId, ids),
        inArray(agentQuestions.status, ['open', 'answered']),
        sql`${agentQuestions.blockerKind} = 'human'`,
      ),
    );
  const people = new Map<string, string[]>();
  const prefixes = new Map<string, string | null>();
  const out: UnaskedWait[] = [];
  for (const r of rows) {
    const d = latest.get(r.id);
    if (!d) continue;
    if (!people.has(r.project_id)) {
      people.set(r.project_id, await projectPeopleOf(r.project_id));
      prefixes.set(r.project_id, await activeIssuePrefix(r.project_id));
    }
    const words = wordsOf(d);
    const alarm = unaskedWaitOf({
      latest: d,
      caseAskCited:
        citedCaseMessages(words).length > 0 && (await citesHeldCaseAsk(r.project_id, words)),
      questions: asked.filter((q) => q.issueId === r.id),
      people: people.get(r.project_id) ?? [],
      now,
      statusSince: new Date(r.status_since),
    });
    if (!alarm) continue;
    out.push({
      projectId: r.project_id,
      issueId: r.id,
      key: formatIssueRef(prefixes.get(r.project_id) ?? null, r.iss_seq),
      status: r.status,
      who: alarm.who,
      since: d.at.toISOString(),
      hours: alarm.hours,
      stage: alarm.stage,
      rule: UNASKED_RULE,
    });
  }
  return out.sort((a, b) => b.hours - a.hours || a.issueId.localeCompare(b.issueId));
}
