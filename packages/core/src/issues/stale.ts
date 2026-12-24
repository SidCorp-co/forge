/**
 * Unblocked work that sat (REQ-130 BC-1): a live issue nothing blocks and no person owes an answer
 * on, with no status move and no run for 12 hours, is stale on its project, with the hours and
 * who holds it. A comment is no work. One read answers the project's stale list, the master's owed line at 12 hours
 * (`masters/owed-stale.ts`) and the owner's digest at 24 (`stale-owner-sweep.ts`).
 *
 * Beside the standing's due (`lib/standing-times.ts:withTimes`, working days per act class), not in
 * place of it: that due dates the NEXT ACT of a wait, and a run holding an issue has none; this
 * clock reads only silence, whoever holds the issue. It moves no status and takes no step for an
 * agent: it names the issue and the hours, and the master decides.
 */

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { projectHasLiveMaster } from '../devices/index.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { blockedByUnsettledSql } from './blocked-by.js';
import { activeIssuePrefix } from './issue-prefix-read.js';
import { holdWaitsOnAPerson } from './park-owed.js';
import { holdsOpenHumanQuestion } from './ports.js';
import { projectMembersOf, projectOwnerOf, projectPeopleOf } from './project-people.js';
import { reasonedDecisionsOn } from './record-events/decision-read.js';

/** Hours of silence after which the project's master is nudged (REQ-130 BC-2). */
export const STALE_MASTER_HOURS = 12;
/** Hours of silence after which the owner is told, one line per issue (REQ-130 BC-2). */
export const STALE_OWNER_HOURS = 24;

/** The statuses whose next move is a master's or a run's: a park, `draft` and a landed issue wait on others. */
const WORKING_STATUSES = ['open', 'reopen', 'in_progress', 'approved', 'needs_info'] as const;

/** Who holds a stale issue: the run whose lease it is, else the project's master. */
export type StaleHolder = { kind: 'run'; label: string } | { kind: 'master'; label: string };

/**
 * Who holds the project's queue (ISS-2139 c8): its master where a live resident master runs, else the
 * person who owns the project, whom nobody has handed the queue to a master for. Read once per project.
 */
export type StaleQueueOwner =
  | { kind: 'master'; label: string }
  | { kind: 'person'; label: string };

export interface StaleIssue {
  projectId: string;
  issueId: string;
  key: string;
  title: string;
  status: string;
  /** ISO 8601: the latest of its last status move, its last run and its filing; never a comment. */
  lastActivityAt: string;
  /** Whole hours since `lastActivityAt`. */
  hours: number;
  holder: StaleHolder;
  /** Who holds the project's queue: a master, or a person where no master runs it. */
  queueOwner: StaleQueueOwner;
  /** Who is told next: the master from 12 hours, the owner from 24. */
  stage: 'master' | 'owner';
}

type Row = {
  id: string;
  project_id: string;
  iss_seq: number;
  title: string;
  status: string;
  last_at: Date | string;
  lease_device: string | null;
};

/**
 * The stale issues of one project (every project where `projectId` is null), longest silent first. An issue a live `blocks` edge holds, one a
 * person owes an answer on (an open human question) and one parked `on_hold` is never stale: each
 * names who it waits on already. A `needs_info` park nobody owes (a resource the master gets) is. So is
 * no issue whose latest reasoned decision names a date still to come (`until`): its master recorded
 * why it waits and when it is revisited, so the silence is the decision's, not a lapse, and the clock
 * counts again from that date (ISS-1863, FB-1164: sidpeak ISS-14 and ISS-199).
 */
export async function staleIssuesOf(
  projectId: string | null,
  now: Date = new Date(),
  atLeastHours: number = STALE_MASTER_HOURS,
): Promise<StaleIssue[]> {
  const statuses = sql.join(
    WORKING_STATUSES.map((s) => sql`${s}`),
    sql`, `,
  );
  const cutoff = new Date(now.getTime() - atLeastHours * 3_600_000);
  const rows = (await db.execute(sql`
    SELECT i.id, i.project_id, i.iss_seq, i.title, i.status, a.last_at,
           (SELECT d.name FROM issue_leases l JOIN devices d ON d.id = l.device_id
             WHERE l.project_id = i.project_id AND l.issue_key = 'ISS-' || i.iss_seq LIMIT 1) AS lease_device
      FROM issues i
      CROSS JOIN LATERAL (SELECT GREATEST(
          i.created_at,
          COALESCE((SELECT max(k.created_at) FROM kernel_transitions k
                     WHERE k.entity = 'issue' AND k.entity_id = i.id), i.created_at),
          COALESCE((SELECT max(GREATEST(r.started_at, r.finished_at)) FROM pipeline_runs r
                     WHERE r.issue_id = i.id), i.created_at),
          COALESCE((SELECT max(l.acquired_at) FROM issue_leases l
                     WHERE l.project_id = i.project_id AND l.issue_key = 'ISS-' || i.iss_seq), i.created_at)
        ) AS last_at) a
      JOIN projects p ON p.id = i.project_id AND p.archived_at IS NULL
     WHERE ${projectId === null ? sql`true` : sql`i.project_id = ${projectId}::uuid`}
       AND i.archived_at IS NULL
       AND i.status IN (${statuses})
       AND a.last_at <= ${cutoff.toISOString()}::timestamptz
       AND NOT ${holdsOpenHumanQuestion(sql`i.id`)}
       AND NOT ${blockedByUnsettledSql({ issueId: sql`i.id`, projectId: sql`i.project_id` })}
     ORDER BY a.last_at, i.id
  `)) as unknown as Row[];
  if (rows.length === 0) return [];
  const decided = await decidedWaits(rows, now);
  const withAPerson = await parksKeptWithAPerson(
    rows.filter((r) => r.status === 'needs_info').map((r) => r.id),
  );
  const live = rows.filter((r) => !decided.has(r.id) && !withAPerson.has(r.id));
  if (live.length === 0) return [];
  const prefixes = new Map<string, string | null>();
  for (const id of new Set(live.map((r) => r.project_id))) {
    prefixes.set(id, await activeIssuePrefix(id));
  }
  const queueOwners = new Map<string, StaleQueueOwner>();
  for (const id of prefixes.keys()) queueOwners.set(id, await queueOwnerOf(id));
  return live.map((r) => {
    const at = new Date(r.last_at);
    const hours = Math.floor((now.getTime() - at.getTime()) / 3_600_000);
    return {
      projectId: r.project_id,
      issueId: r.id,
      key: formatIssueRef(prefixes.get(r.project_id) ?? null, r.iss_seq),
      title: r.title,
      status: r.status,
      lastActivityAt: at.toISOString(),
      hours,
      holder: r.lease_device
        ? { kind: 'run', label: r.lease_device }
        : { kind: 'master', label: 'the project master' },
      queueOwner: queueOwners.get(r.project_id) as StaleQueueOwner,
      stage: hours >= STALE_OWNER_HOURS ? 'owner' : 'master',
    };
  });
}

async function queueOwnerOf(projectId: string): Promise<StaleQueueOwner> {
  if (await projectHasLiveMaster(projectId)) {
    return { kind: 'master', label: 'the project master' };
  }
  const owner = await projectOwnerOf(projectId);
  return { kind: 'person', label: owner?.name ?? 'the project owner' };
}

async function decidedWaits(rows: readonly Row[], now: Date): Promise<Set<string>> {
  const decisions = await reasonedDecisionsOn(rows.map((r) => r.id));
  const projectOf = new Map(rows.map((r) => [r.id, r.project_id]));
  const people = new Map<string, string[]>();
  for (const id of heldByDecision(decisions, now)) {
    const project = projectOf.get(id);
    if (!project || people.has(project)) continue;
    const [members, owner] = await Promise.all([
      projectMembersOf(project),
      projectOwnerOf(project),
    ]);
    const humans = members.filter((m) => m.kind !== 'agent');
    people.set(
      project,
      [...humans, ...(owner ? [owner] : [])].map((m) => m.name),
    );
  }
  return heldByDecision(decisions, now, (d) =>
    namesWhatItWaitsOn(d, people.get(projectOf.get(d.issueId) ?? '')),
  );
}

export interface MovedSince {
  closed: number;
  dropped: number;
  dispatched: number;
  parked: number;
}

export async function issuesMovedSince(projectId: string, since: Date): Promise<MovedSince> {
  const to = (...statuses: string[]) =>
    sql`count(DISTINCT k.entity_id) FILTER (WHERE k.to_status IN (${sql.join(
      statuses.map((v) => sql`${v}`),
      sql`, `,
    )}))::int`;
  const [row] = (await db.execute(sql`
    SELECT ${to('closed')} AS closed, ${to('dropped')} AS dropped,
           ${to('in_progress')} AS dispatched, ${to('on_hold', 'needs_info')} AS parked
      FROM kernel_transitions k
      JOIN issues i ON i.id = k.entity_id
     WHERE k.entity = 'issue' AND i.project_id = ${projectId}::uuid
       AND k.created_at > ${since.toISOString()}::timestamptz
  `)) as unknown as MovedSince[];
  return row ?? { closed: 0, dropped: 0, dispatched: 0, parked: 0 };
}

/**
 * The parks an answer kept parked on a person (ISS-1739): the newest answered round carries a hold,
 * answered after the park was entered, whose stated party is not the master (`waitsOn`) or, where it
 * stated none, whose words name a person (`park-owed.ts:holdWaitsOnAPerson`). Like an open human
 * question, such a park names who it waits on already, so silence on it is not a lapse. A hold that
 * waits on the master stays here: resuming it is the master's act.
 */
async function parksKeptWithAPerson(ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = (await db.execute(sql`
    SELECT DISTINCT ON (i.id) i.id::text AS id, i.project_id::text AS project_id, q.steps -> -1 -> 'hold' AS hold
      FROM issues i
      JOIN agent_questions q ON q.issue_id = i.id AND q.status = 'answered'
     WHERE i.id IN (${sql.join(
       ids.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})
       AND q.steps -> -1 -> 'hold' IS NOT NULL
       AND q.steps -> -1 -> 'hold' -> 'blockedBy' IS NULL
       AND (q.steps -> -1 ->> 'answeredAt')::timestamptz >
           COALESCE((SELECT max(k.created_at) FROM kernel_transitions k
                      WHERE k.entity = 'issue' AND k.entity_id = i.id
                        AND k.to_status = 'needs_info'), 'epoch'::timestamptz)
     ORDER BY i.id, (q.steps -> -1 ->> 'answeredAt')::timestamptz DESC
  `)) as unknown as Array<{
    id: string;
    project_id: string;
    hold: Parameters<typeof holdWaitsOnAPerson>[0];
  }>;
  const people = new Map<string, string[]>();
  for (const projectId of new Set(rows.map((r) => r.project_id))) {
    people.set(projectId, await projectPeopleOf(projectId));
  }
  return new Set(
    rows.filter((r) => holdWaitsOnAPerson(r.hold, people.get(r.project_id))).map((r) => r.id),
  );
}

// A master's own dated "queued" names no person, so it must not hide the issue; "owner rule" is a noun (ISS-2072, ISS-1855).
const ROLE = 'owner|orchestrator|operator|BA|vendor|customer|person';
const NEGATED = /\b(?:no|nobody|none|not|never|nor)\b[^.;]{0,20}$/i;
const ACTS =
  'opens?|answers?|decides?|confirms?|approves?|names?|says?|rules|supplies|provides?|gives?|signs?|grants?';

function waitPatterns(people: readonly string[]): { may: RegExp; until: RegExp } {
  const names = people
    .map((n) => n.trim())
    .filter((n) => n.length >= 3)
    .map((n) => n.replace(/[.*+?^$()|{}[\]\\]/g, '\\$&'));
  const person = `(?<![\\p{L}\\p{N}])(?:${[ROLE, ...names].join('|')})(?![\\p{L}\\p{N}])`;
  const subject = `${person}(?!\\s+(?:rule|ruling|policy)\\b)`;
  return {
    may: new RegExp(
      `\\bwait(?:s|ing)? (?:on|for) (?:the |an? )?${person}|${subject}[^.;]{0,30}\\b(?:decides?|answers?|supplies|provides?|confirms?|approves?|rules|owes?|must|to (?:decide|answer|supply|confirm|rule))\\b`,
      'giu',
    ),
    until: new RegExp(
      `\\b(?:until|unless|before) (?:(?:the |an? )?${person}|he|she|they) (?:${ACTS})\\b`,
      'iu',
    ),
  };
}

export const namesWhatItWaitsOn = (
  d: { condition: string | null; decision: string | null; why: string },
  people: readonly string[] = [],
): boolean => d.condition !== null || claimsAWait(`${d.decision ?? ''} ${d.why}`, people);

function claimsAWait(text: string, people: readonly string[]): boolean {
  const { may, until } = waitPatterns(people);
  if (until.test(text)) return true;
  return [...text.matchAll(may)].some((m) => !NEGATED.test(text.slice(0, m.index)));
}

/**
 * The issues whose newest reasoned decision still holds on a date: `until` names a day after `now`.
 * `decisions` is newest first (`reasonedDecisionsOn`), so the first of each issue is its latest; an
 * older one never holds an issue its master has since decided otherwise. A condition holds no clock.
 */
export function heldByDecision<D extends { issueId: string; until: Date | null }>(
  decisions: readonly D[],
  now: Date,
  namesAWait: (d: D) => boolean = () => true,
): Set<string> {
  const latest = new Map<string, Date | null>();
  for (const d of decisions) {
    if (latest.has(d.issueId)) continue;
    latest.set(d.issueId, namesAWait(d) ? d.until : null);
  }
  return new Set(
    [...latest].filter(([, until]) => until !== null && until > now).map(([id]) => id),
  );
}
