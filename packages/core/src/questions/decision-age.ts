// How long an owed round has waited (REQ-68 BC-8). Day 3 reminds the people who owe it. Day 14 has
// the agent propose deferring or dropping the requirement it holds up, or, where it holds up none,
// the drop its own options offer. Each stamp counts only for the round asked before it, so a new
// round starts its own clock and nothing is reset.

import { REQUIREMENT_MACHINE } from '@forge/contracts/requirement-machine';
import { STEWARD_DECISION_OPTION_IDS } from '@forge/contracts/steward';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions } from '../db/schema-questions.js';
import { sqlTimestamp } from '../db/sql-timestamp.js';

/** The day an owed round reminds the people who owe it. */
export const REMIND_AFTER_DAYS = 3;
/** The day the agent proposes deferring or dropping the requirement a round holds up. */
export const ESCALATE_AFTER_DAYS = 14;

export type DecisionAgeStamp = 'remindedAt' | 'escalatedAt';

const DAY_MS = 86_400_000;

/**
 * Whether a decision touched at `touchedAt` has waited the days the agent proposes after: the Needs
 * you read and the morning reminder (`support/wait-reminder-waits.ts`) read it alike.
 */
export const waitedToPropose = (touchedAt: string | null, now: Date): boolean =>
  touchedAt !== null && now.getTime() - Date.parse(touchedAt) >= ESCALATE_AFTER_DAYS * DAY_MS;

/** When the current round was asked: its own `askedAt`, else when the question was written. */
const roundAskedAt = sql`coalesce((${agentQuestions.steps} -> -1 ->> 'askedAt')::timestamptz, ${agentQuestions.createdAt})`;

/**
 * The requirement a round holds up: the one it is asked of, else the one it is about, else the one
 * the issue it is asked on is planned against (K98 on dev.325: ISS-933's decision proposed nothing).
 */
export const requirementOf = sql`coalesce(${agentQuestions.requirementId},
  case when ${agentQuestions.about} ->> 'kind' = 'requirement'
    then (${agentQuestions.about} ->> 'requirementId')::uuid end,
  (select i.requirement_id from issues i where i.id = ${agentQuestions.issueId}))`;

export type RequirementLinks = 'none' | 'idle' | 'working';

/**
 * What the issues linked to the requirement a round holds up leave a defer or a drop: `working` (one
 * past draft and not closed) refuses both, `idle` (only drafts or closed ones) refuses the drop,
 * `none` refuses neither (`requirements/deferral-rules.ts`, `acceptance-rules.ts:dropRefusals`).
 */
export const requirementLinks = sql<RequirementLinks>`(select case
  when exists (select 1 from issues i where i.requirement_id = ${requirementOf}
    and i.status not in ('draft', 'closed', 'dropped')) then 'working'
  when exists (select 1 from issues i where i.requirement_id = ${requirementOf}
    and i.status <> 'dropped') then 'idle'
  else 'none' end)`;

/** The option ids that drop or withdraw the item a steward decision is about: its own decline. */
export const DECLINE_OPTION_IDS = [
  STEWARD_DECISION_OPTION_IDS.drop,
  STEWARD_DECISION_OPTION_IDS.withdraw,
] as const;

/** Whether the current round offers its item's own drop or withdraw. */
const offersDecline = sql`exists (select 1 from jsonb_array_elements(
  coalesce(${agentQuestions.steps} -> -1 -> 'options', '[]'::jsonb)) o
  where o ->> 'id' in (${sql.join(
    DECLINE_OPTION_IDS.map((id) => sql`${id}`),
    sql`, `,
  )}))`;

export interface AgedRound {
  id: string;
  projectId: string;
  askedBy: string | null;
  prompt: string;
  round: number;
  askedAt: string;
  /** The item it stands on or names, by key, for the notice; null where it names none. */
  itemKey: string | null;
  issueId: string | null;
  /** The requirement or feedback item it is asked of, whose one bell row its reminder joins (ISS-456). */
  requirementId: string | null;
  feedbackId: string | null;
  /** The requirement it holds up, with the status deciding which proposals apply; null where none. */
  requirement: { key: string; status: string; links: RequirementLinks } | null;
  /** Its round offers its item's own drop or withdraw: what day 14 proposes where no requirement applies. */
  declinable: boolean;
}

/**
 * Every open round a person owes, asked at or before `cutoff`, not yet stamped `stamp` for this
 * round. Oldest first.
 */
export async function agedRounds(stamp: DecisionAgeStamp, cutoff: Date): Promise<AgedRound[]> {
  const column = agentQuestions[stamp];
  const rows = await db
    .select({
      id: agentQuestions.id,
      projectId: agentQuestions.projectId,
      askedBy: agentQuestions.askedBy,
      issueId: agentQuestions.issueId,
      requirementId: agentQuestions.requirementId,
      feedbackId: agentQuestions.feedbackId,
      prompt: sql<string>`${agentQuestions.steps} -> -1 ->> 'prompt'`,
      round: sql<number>`(${agentQuestions.steps} -> -1 ->> 'round')::int`,
      askedAt: sql<string>`${roundAskedAt}`,
      itemKey: sql<string | null>`coalesce(
        (select 'ISS-' || i.iss_seq from issues i where i.id = ${agentQuestions.issueId}),
        (select 'REQ-' || r.req_seq from requirements r where r.id = ${requirementOf}),
        (select 'FB-' || f.fb_seq from feedback f where f.id = coalesce(${agentQuestions.feedbackId},
          case when ${agentQuestions.about} ->> 'kind' = 'feedback'
            then (${agentQuestions.about} ->> 'feedbackId')::uuid end)))`,
      requirementKey: sql<
        string | null
      >`(select 'REQ-' || r.req_seq from requirements r where r.id = ${requirementOf})`,
      requirementStatus: sql<
        string | null
      >`(select r.status from requirements r where r.id = ${requirementOf})`,
      requirementLinks,
      declinable: sql<boolean>`${offersDecline}`,
    })
    .from(agentQuestions)
    .where(
      and(
        eq(agentQuestions.status, 'open'),
        eq(agentQuestions.blockerKind, 'human'),
        isNull(agentQuestions.batchId),
        sql`${roundAskedAt} <= ${sqlTimestamp(cutoff)}`,
        or(isNull(column), sql`${column} < ${roundAskedAt}`),
      ),
    )
    .orderBy(roundAskedAt);
  return rows.map(
    ({ requirementKey, requirementStatus, requirementLinks: links, askedAt, ...r }) => ({
      ...r,
      askedAt: new Date(askedAt).toISOString(),
      requirement:
        requirementKey && requirementStatus
          ? { key: requirementKey, status: requirementStatus, links }
          : null,
    }),
  );
}

/**
 * Stamp these rounds, each only while still open and unstamped for its round. Returns the ids
 * stamped, so a sweep running beside another never stamps twice.
 */
export async function stampAgedRounds(
  stamp: DecisionAgeStamp,
  ids: readonly string[],
  now: Date,
): Promise<string[]> {
  if (ids.length === 0) return [];
  const column = agentQuestions[stamp];
  const rows = await db
    .update(agentQuestions)
    .set({ [stamp]: now })
    .where(
      and(
        inArray(agentQuestions.id, [...ids]),
        eq(agentQuestions.status, 'open'),
        or(isNull(column), sql`${column} < ${roundAskedAt}`),
      ),
    )
    .returning({ id: agentQuestions.id });
  return rows.map((r) => r.id);
}

/** Whether day 14 has a proposal for a round: a defer or drop of its requirement, or its own drop. */
export const proposable = (r: Pick<AgedRound, 'requirement' | 'declinable'>): boolean =>
  (r.requirement !== null &&
    escalationActs(r.requirement.status, r.requirement.links).length > 0) ||
  r.declinable;

/**
 * What the agent may propose for a requirement a round has held up 14 days: a defer and a drop, each
 * only where the requirement machine has that edge from its status and its linked issues leave the
 * act standing, so a proposal pressed as offered is never refused. Empty means nothing to propose.
 */
export function escalationActs(
  status: string,
  links: RequirementLinks,
): Array<'requirement.defer' | 'requirement.drop'> {
  const to = (target: string) =>
    REQUIREMENT_MACHINE.edges.some((e) => e.from === status && e.to === target);
  return [
    ...(to('deferred') && links !== 'working' ? (['requirement.defer'] as const) : []),
    ...(to('dropped') && links === 'none' ? (['requirement.drop'] as const) : []),
  ];
}
