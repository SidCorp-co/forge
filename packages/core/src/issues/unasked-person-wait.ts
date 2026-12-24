/**
 * A row waiting on a named person with no question delivered to that person (REQ-130 BC-8, ISS-2076).
 * A master's reasoned decision that says an issue waits on the owner, a member or another person is
 * the only trace of that wait when nobody was asked: the stale list hides such an issue because its
 * decision "names what it waits on" (`stale.ts:decidedWaits`), though no person was ever told, which
 * is how a critical deploy sat on the owner's word until the owner complained. The wait stands as
 * written; what is missing is the question, so core raises an ALARM, never a refusal (an agent that
 * skips a step is answered with a signal and teaching, `prompt-is-a-map`): the project's master is
 * nudged from 2 hours, the owner is told from 12. A question delivered to a person (an open human
 * question, or one answered since the decision) ends it.
 */

import { recordAction } from '@forge/contracts/record-events';
import { and, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions } from '../db/schema-questions.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { blockedByUnsettledSql } from './blocked-by.js';
import { activeIssuePrefix } from './issue-prefix-read.js';
import { personNamedBy } from './park-owed.js';
import { projectPeopleOf } from './project-people.js';
import { type ReasonedDecision, reasonedDecisionsOn } from './record-events/decision-read.js';
import { namesWhatItWaitsOn } from './stale.js';

/** Hours after which the master is nudged to ask the person. */
export const UNASKED_MASTER_HOURS = 2;
/** Hours after which the owner is told. */
export const UNASKED_OWNER_HOURS = 12;
/** The rule the alarm names, in the master's line and the owner's notice. */
export const UNASKED_RULE = 'person-wait-unasked';

const LIVE_STATUSES = ['open', 'reopen', 'in_progress', 'approved', 'needs_info', 'on_hold'] as const;

export interface UnaskedWait {
  projectId: string;
  issueId: string;
  key: string;
  status: string;
  /** Who the decision says it waits on: a member's name, else "the owner" or "a person". */
  who: string;
  /** ISO 8601: when the decision that states the wait was written; the clock starts here. */
  since: string;
  hours: number;
  stage: 'master' | 'owner';
  rule: typeof UNASKED_RULE;
}

/** A question put to a person on the issue, as the delivery read sees it. */
export interface PersonQuestion {
  createdAt: Date;
  status: string;
}

/** Which of the two alarms the hours have reached, or null below the first. */
export const unaskedStageOf = (hours: number): 'master' | 'owner' | null =>
  hours >= UNASKED_OWNER_HOURS ? 'owner' : hours >= UNASKED_MASTER_HOURS ? 'master' : null;

/** The one who the words name, for the line; a person the project does not know is "a person". */
export function waitingOnWho(text: string, people: readonly string[]): string {
  return personNamedBy(text, people) ?? (/\bowner\b/i.test(text) ? 'the owner' : 'a person');
}

/**
 * The alarm one issue owes, or null. `latest` is the issue's newest reasoned decision: it speaks for
 * the issue (an older one never does). A question counts as delivered when it is still open, or was
 * asked of a person since the decision; a voided one was never an answer to wait for.
 */
export function unaskedWaitOf(input: {
  latest: Pick<ReasonedDecision, 'at' | 'decision' | 'why' | 'condition'>;
  questions: readonly PersonQuestion[];
  people: readonly string[];
  now: Date;
}): { who: string; hours: number; stage: 'master' | 'owner' } | null {
  const { latest, questions, people, now } = input;
  const words = `${latest.decision ?? ''} ${latest.why} ${latest.condition ?? ''}`;
  if (!namesWhatItWaitsOn({ condition: null, decision: latest.decision, why: words.trim() }, people)) {
    return null;
  }
  const delivered = questions.some(
    (q) => q.status === 'open' || (q.status === 'answered' && q.createdAt >= latest.at),
  );
  if (delivered) return null;
  const hours = Math.floor((now.getTime() - latest.at.getTime()) / 3_600_000);
  const stage = unaskedStageOf(hours);
  return stage ? { who: waitingOnWho(words, people), hours, stage } : null;
}

/** Every live issue of the project (all projects where `projectId` is null) waiting on a person nobody asked, longest first. */
export async function unaskedPersonWaitsOf(
  projectId: string | null,
  now: Date = new Date(),
): Promise<UnaskedWait[]> {
  const statuses = sql.join(
    LIVE_STATUSES.map((s) => sql`${s}`),
    sql`, `,
  );
  const rows = (await db.execute(sql`
    SELECT i.id::text AS id, i.project_id::text AS project_id, i.iss_seq, i.status
      FROM issues i
      JOIN projects p ON p.id = i.project_id AND p.archived_at IS NULL
     WHERE ${projectId === null ? sql`true` : sql`i.project_id = ${projectId}::uuid`}
       AND i.archived_at IS NULL
       AND i.status IN (${statuses})
       AND EXISTS (SELECT 1 FROM activity_log a
                    WHERE a.issue_id = i.id AND a.action = ${recordAction('decision')})
       AND NOT ${blockedByUnsettledSql({ issueId: sql`i.id`, projectId: sql`i.project_id` })}
  `)) as unknown as Array<{ id: string; project_id: string; iss_seq: number; status: string }>;
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const latest = new Map<string, ReasonedDecision>();
  // newest first: the first of an issue is the one that speaks for it
  for (const d of await reasonedDecisionsOn(ids)) if (!latest.has(d.issueId)) latest.set(d.issueId, d);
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
    const alarm = unaskedWaitOf({
      latest: d,
      questions: asked.filter((q) => q.issueId === r.id),
      people: people.get(r.project_id) ?? [],
      now,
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
