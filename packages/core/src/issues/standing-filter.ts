import { ISSUE_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import type { IssueStandingRow } from '@forge/contracts/issue-standing';
import { WAITING_KIND_MARKS, type WaitingKind } from '@forge/contracts/standing';
import { portSlot } from '../lib/port-slot.js';

export const WAITING_ON_FILTERS = ['me', 'person', 'agent', 'running', 'issue', 'release'] as const;
export type WaitingOnFilter = (typeof WAITING_ON_FILTERS)[number];

/** What needs a look. `quiet` is no write for 24 hours on unfinished work. */
export const ATTENTION_FILTERS = ['blocked', 'blocking', 'stuck', 'overdue', 'quiet'] as const;
export type AttentionFilter = (typeof ATTENTION_FILTERS)[number];

export const QUIET_AFTER_MS = 24 * 60 * 60 * 1000;

export const STANDING_SORT = 'standing';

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

export function waitingClassOf(kind: WaitingKind): WaitingClass {
  if (kind === 'answer') return 'person';
  return kind === 'run' ? 'running' : CLASS_OF_MARK[WAITING_KIND_MARKS[kind]];
}

export interface StandingFacts {
  waiting: WaitingClass;
  blocked: boolean;
  blocking: boolean;
  stuck: boolean;
  overdue: boolean;
  tier: 1 | 2 | 3;
}

const FINISHED: readonly string[] = ISSUE_TERMINAL_STATUSES;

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

export function idsAtTier(facts: ReadonlyMap<string, StandingFacts>, tier: 1 | 2): string[] {
  return [...facts].filter(([, f]) => f.tier === tier).map(([id]) => id);
}

export interface IssueEtaPort {
  etaOf: (projectId: string, now: Date) => Promise<ReadonlyMap<string, string>>;
}
const slot = portSlot<IssueEtaPort>('issues-standing-filter', 'provideIssueEtaPort');
export const provideIssueEtaPort = slot.provide;
export const issueEtas = slot.port('etaOf');
