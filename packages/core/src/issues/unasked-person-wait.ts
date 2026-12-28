import { recordAction } from '@forge/contracts/record-events';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions } from '../db/schema-questions.js';
import { supportActions } from '../db/schema-support.js';
import { citedChatIds } from '../lib/chat-ids.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { blockedByUnsettledSql } from './blocked-by.js';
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

const wordsOf = (d: Pick<ReasonedDecision, 'decision' | 'why' | 'condition'>) =>
  `${d.decision ?? ''} ${d.why} ${d.condition ?? ''}`;

export function unaskedWaitOf(input: {
  latest: Pick<ReasonedDecision, 'at' | 'decision' | 'why' | 'condition'>;
  questions: readonly PersonQuestion[];
  people: readonly string[];
  now: Date;
  /** The chat message ids the record holds as a master's posts: a decision citing one names the ask (c34). */
  postedAsks?: ReadonlySet<string>;
}): { who: string; hours: number; stage: 'master' | 'owner' } | null {
  const { latest, questions, people, now } = input;
  if (citedChatIds(wordsOf(latest)).some((id) => input.postedAsks?.has(id))) return null;
  const words = wordsOf(latest);
  if (
    !namesWhatItWaitsOn({ condition: null, decision: latest.decision, why: words.trim() }, people)
  ) {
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
  const cited = [...new Set([...latest.values()].flatMap((d) => citedChatIds(wordsOf(d))))];
  const postedAsks = new Set(
    cited.length === 0
      ? []
      : (
          await db
            .select({ id: supportActions.externalId })
            .from(supportActions)
            .where(
              and(
                eq(supportActions.tool, 'master_post'),
                inArray(supportActions.externalId, cited),
              ),
            )
        ).flatMap((p) => (p.id ? [p.id] : [])),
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
      postedAsks,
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
