// The standing joined into the paged issue search (REQ-147 BC-1, ISS-2145): the Waiting on and
// Needs attention filters and the default "standing" order are read from the one standing read
// (`standing-read.ts:listIssueStanding`) and applied BEFORE the page and the counts, so rows and
// counts are one query and a count is what its filter lists. Pure: the read is `standing-filter-read`
// in `list-service.ts`; every rule below is a unit test.

import { ISSUE_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import type { IssueStandingRow } from '@forge/contracts/issue-standing';
import { WAITING_KIND_MARKS, type WaitingKind } from '@forge/contracts/standing';
import { portSlot } from '../lib/port-slot.js';

/** Whom an issue waits on, in the words a person filters by. `me` is a question asked of the viewer by name. */
export const WAITING_ON_FILTERS = ['me', 'person', 'agent', 'issue', 'release'] as const;
export type WaitingOnFilter = (typeof WAITING_ON_FILTERS)[number];

/** What needs a look. `quiet` is no write for 24 hours on unfinished work. */
export const ATTENTION_FILTERS = ['blocked', 'blocking', 'stuck', 'overdue', 'quiet'] as const;
export type AttentionFilter = (typeof ATTENTION_FILTERS)[number];

export const QUIET_AFTER_MS = 24 * 60 * 60 * 1000;

/** The `sort` that reads needs me, blocked or stuck, overdue, the rest, then priority, then oldest update. */
export const STANDING_SORT = 'standing';

/** The party classes the standing's wait kinds fold to; a wait on nobody, a gate or the system is `none`. */
export type WaitingClass = Exclude<WaitingOnFilter, 'me'> | 'none';

const CLASS_OF_MARK = {
  you: 'person',
  person: 'person',
  agent: 'agent',
  issue: 'issue',
  release: 'release',
  system: 'none',
  project: 'none',
  none: 'none',
} as const satisfies Record<(typeof WAITING_KIND_MARKS)[WaitingKind], WaitingClass>;

/** `answer` names no one but a person owes it (`standing-answer.ts`), so it is a person's wait. */
export function waitingClassOf(kind: WaitingKind): WaitingClass {
  return kind === 'answer' ? 'person' : CLASS_OF_MARK[WAITING_KIND_MARKS[kind]];
}

export interface StandingFacts {
  waiting: WaitingClass;
  blocked: boolean;
  blocking: boolean;
  stuck: boolean;
  overdue: boolean;
  /** 1 blocked or stuck, 2 overdue, 3 the rest; tier 0 (needs me) is the viewer's and is read in SQL. */
  tier: 1 | 2 | 3;
}

const FINISHED: readonly string[] = ISSUE_TERMINAL_STATUSES;

/**
 * One issue's facts. `etaAt` is the forecast's p50 for it (null where the forecast holds none), the same
 * moment the table's ETA cell reads, so Overdue here is "Overdue by N days" there.
 */
export function standingFactsOf(
  row: Pick<IssueStandingRow, 'status' | 'standing'>,
  etaAt: string | null,
  now: Date,
): StandingFacts {
  const finished = FINISHED.includes(row.status);
  const s = row.standing;
  const stuck = !finished && s.times.stuck !== null;
  const blocked = !finished && s.blockedBy.length > 0;
  const overdue = !finished && etaAt !== null && Date.parse(etaAt) < now.getTime();
  return {
    waiting: finished ? 'none' : waitingClassOf(s.waitingOn.kind),
    blocked,
    blocking: !finished && s.blocks.length > 0,
    stuck,
    overdue,
    tier: blocked || stuck ? 1 : overdue ? 2 : 3,
  };
}

/** The ids whose facts satisfy `want`: one of the chosen waiting classes, and ANY chosen attention flag (the filter is a union: each chip alone lists its own count). */
export function idsMatching(
  facts: ReadonlyMap<string, StandingFacts>,
  want: {
    waiting?: readonly Exclude<WaitingOnFilter, 'me'>[] | undefined;
    attention?: readonly Exclude<AttentionFilter, 'quiet'>[] | undefined;
  },
): string[] {
  const out: string[] = [];
  for (const [id, f] of facts) {
    if (want.waiting?.length && !want.waiting.includes(f.waiting as never)) continue;
    if (want.attention?.length && !want.attention.some((a) => f[a])) continue;
    out.push(id);
  }
  return out;
}

/** The ids at `tier`, for the order's CASE. */
export function idsAtTier(facts: ReadonlyMap<string, StandingFacts>, tier: 1 | 2): string[] {
  return [...facts].filter(([, f]) => f.tier === tier).map(([id]) => id);
}

/** Each open issue's forecast p50, by issue id: the forecast module's half, handed in at boot (`work-ports.ts`). */
export interface IssueEtaPort {
  etaOf: (projectId: string, now: Date) => Promise<ReadonlyMap<string, string>>;
}
const slot = portSlot<IssueEtaPort>('issues-standing-filter', 'provideIssueEtaPort');
export const provideIssueEtaPort = slot.provide;
export const issueEtas = slot.port('etaOf');
