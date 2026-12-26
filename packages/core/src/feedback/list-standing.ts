/**
 * What a feedback item's standing reads beyond its own row (REQ-48 BC-9): the own standing of each
 * issue still carrying it, read with no viewer, its newest triage decision, its open clarification,
 * and whether a master serves the project; then, per item, the carrier it rolls up and the draft that holds it triaged.
 */

import type { FeedbackPhase } from '@forge/contracts/feedback';
import type { IssueStanding } from '@forge/contracts/issue-standing';
import type { MasterServing } from '@forge/contracts/steward';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { uuidArray } from '../db/raw-sql.js';
import { memoizedPerId } from '../db/read-memo.js';
import { feedbackDecisions } from '../db/schema-feedback.js';
import { agentQuestions, type QuestionStep } from '../db/schema-questions.js';
import { issueWaitsOf } from '../issues/index.js';
import { masterServingOf } from '../masters/index.js';
import {
  type OpenClarification,
  oldestOpenOf,
  openClarificationRows,
} from './clarification-open.js';
import type { Row } from './read.js';
import type { CarrierStanding } from './standing.js';
import { specOnlyCarriers } from './standing-carrier.js';

export interface StandingFacts {
  /** Each owed carrier issue's own standing, by issue id, read with no viewer. */
  carrierStandings: Map<string, IssueStanding>;
  /** Each row's newest triage decision: since when its wait stands where no carrier says. */
  decidedAt: Map<string, Date>;
  /** Whether a live master serves the project (`masters/read.ts:masterServingOf`). */
  master: MasterServing;
  /** Each row's open clarification, where one is: it waits on its reporter (ISS-1382). */
  clarifications: Map<string, OpenClarification>;
}

/** What `linkedOf` reads for every row's standing, in one statement each. */
export async function standingFactsOf(
  projectId: string,
  rows: readonly Row[],
  issueRows: readonly { id: string; status: string }[],
  carrying: ReadonlySet<string>,
): Promise<StandingFacts> {
  const owed = issueRows
    .filter((i) => carrying.has(i.id) && i.status !== 'closed' && i.status !== 'dropped')
    .map((i) => i.id);
  const [waits, triage, master] = await Promise.all([
    issueWaitsOf(projectId, owed),
    triageFactsOf(rows.map((r) => r.id)),
    masterServingOf(projectId),
  ]);
  const decidedAt = new Map<string, Date>();
  const clarifications = new Map<string, OpenClarification>();
  for (const [id, t] of triage) {
    if (t.decidedAt) decidedAt.set(id, t.decidedAt);
    if (t.clarification) clarifications.set(id, t.clarification);
  }
  return {
    carrierStandings: new Map([...waits].map(([id, c]) => [id, c.standing])),
    decidedAt,
    master,
    clarifications,
  };
}

const OWES_TRIAGE: readonly FeedbackPhase[] = ['new', 'reopened', 'triaged'];

/**
 * The clarification an item waits on its reporter for: one open where a triage is owed, and no draft
 * carrier holds it, as the master's owed list leaves such an item off (ISS-1382); else undefined.
 */
export function askedOf(
  id: string,
  phase: FeedbackPhase,
  draft: string | null,
  l: Pick<StandingFacts, 'clarifications'>,
): OpenClarification | undefined {
  return OWES_TRIAGE.includes(phase) && !draft ? l.clarifications.get(id) : undefined;
}

interface TriageFacts {
  decidedAt?: Date;
  clarification?: OpenClarification;
}

/**
 * Each item's newest triage decision and its open clarification, by item id, in one statement: an
 * item's decisions and questions are its own, so every project's asks are one read (ISS-1070 r6).
 */
async function triageFactsOf(feedbackIds: readonly string[]): Promise<Map<string, TriageFacts>> {
  return memoizedPerId('feedbackTriageFacts', feedbackIds, async (some) => {
    if (some.length === 0) return new Map();
    // the decision rows carry no steps: the union is typed as both kinds read
    const rows: { feedbackId: string | null; at: Date | null; steps: QuestionStep[] | null }[] =
      await db
        .select({
          feedbackId: sql<string | null>`${feedbackDecisions.feedbackId}`,
          at: sql<Date>`max(${feedbackDecisions.decidedAt})`.mapWith(feedbackDecisions.decidedAt),
          steps: sql<QuestionStep[] | null>`NULL::jsonb`.mapWith(agentQuestions.steps),
        })
        .from(feedbackDecisions)
        .where(sql`${feedbackDecisions.feedbackId} = ANY(${uuidArray(some)})`)
        .groupBy(feedbackDecisions.feedbackId)
        .unionAll(openClarificationRows(some));
    const out = new Map<string, TriageFacts>();
    // a clarification row always carries its steps
    for (const r of rows)
      if (r.feedbackId && !r.steps && r.at) out.set(r.feedbackId, { decidedAt: new Date(r.at) });
    for (const [id, clarification] of oldestOpenOf(rows))
      out.set(id, { ...out.get(id), clarification });
    return out;
  });
}

/**
 * The owed carrier a planned item rolls up and the first draft carrier, where there is one: a stuck
 * carrier first (the oldest), else the first owed (REQ-48 BC-9).
 */
/** Each item's newest own decision (a triage, route, reopen or snooze), by id: when its own wait last moved, whatever its carriers did since (FB-1540). */
export async function ownMovesOf(feedbackIds: readonly string[]): Promise<Map<string, Date>> {
  const facts = await triageFactsOf(feedbackIds);
  return new Map(
    [...facts].flatMap(([id, f]) => (f.decidedAt ? [[id, f.decidedAt] as const] : [])),
  );
}

export function carriersOf(
  r: Row,
  l: StandingFacts & {
    routeIssues: Map<string, string[]>;
    issues: Map<string, { key: string; title: string; status: string; spec?: boolean }>;
  },
): { carrier: CarrierStanding | null; draft: string | null; specOnly: string[] } {
  const owed = (l.routeIssues.get(r.id) ?? []).flatMap((id) => {
    const issue = l.issues.get(id);
    const own = l.carrierStandings.get(id);
    return issue && own ? [{ key: issue.key, title: issue.title, status: issue.status, own }] : [];
  });
  const draft = owed.find((c) => c.status === 'draft')?.key ?? null;
  const live = owed.filter((c) => c.status !== 'draft');
  const stuck = live
    .filter((c) => c.own.times.stuck)
    .sort((a, b) => (a.own.times.stuck?.since ?? '').localeCompare(b.own.times.stuck?.since ?? ''));
  const first = stuck[0] ?? live[0];
  const specOnly = specOnlyCarriers(
    (l.routeIssues.get(r.id) ?? []).flatMap((id) => {
      const issue = l.issues.get(id);
      return issue ? [issue] : [];
    }),
  );
  return {
    draft,
    specOnly,
    carrier: first
      ? {
          key: first.key,
          title: first.title,
          waitingOn: first.own.waitingOn,
          since: new Date(first.own.times.since),
          stuck: first.own.times.stuck,
        }
      : null,
  };
}
