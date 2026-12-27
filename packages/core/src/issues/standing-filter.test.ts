import type { IssueStandingRow } from '@forge/contracts/issue-standing';
import type { WaitingKind } from '@forge/contracts/standing';
import { describe, expect, it } from 'vitest';
import {
  idsAtTier,
  idsMatching,
  type StandingFacts,
  standingFactsOf,
  waitingClassOf,
} from './standing-filter.js';

const NOW = new Date('2026-12-24T12:00:00Z');

function row(
  over: {
    status?: IssueStandingRow['status'];
    kind?: WaitingKind;
    blockedBy?: number;
    blocks?: number;
    stuck?: boolean;
  } = {},
) {
  return {
    status: over.status ?? 'in_progress',
    standing: {
      waitingOn: { kind: over.kind ?? 'run' },
      blockedBy: Array.from({ length: over.blockedBy ?? 0 }),
      blocks: Array.from({ length: over.blocks ?? 0 }),
      times: { stuck: over.stuck ? { code: 'x' } : null },
    },
  } as unknown as Pick<IssueStandingRow, 'status' | 'standing'>;
}

const PAST = '2026-12-22T12:00:00Z';
const FUTURE = '2026-12-26T12:00:00Z';

describe('waitingClassOf', () => {
  it('folds every wait kind to the words a person filters by', () => {
    expect(waitingClassOf('person')).toBe('person');
    expect(waitingClassOf('answer')).toBe('person');
    expect(waitingClassOf('admins')).toBe('person');
    expect(waitingClassOf('run')).toBe('running');
    expect(waitingClassOf('master')).toBe('agent');
    expect(waitingClassOf('judge')).toBe('agent');
    expect(waitingClassOf('issue')).toBe('issue');
    expect(waitingClassOf('release')).toBe('release');
    expect(waitingClassOf('none')).toBe('none');
    expect(waitingClassOf('gate')).toBe('none');
  });
});

describe('standingFactsOf', () => {
  it('tiers blocked or stuck before overdue before the rest', () => {
    expect(standingFactsOf(row({ blockedBy: 1 }), PAST, NOW).tier).toBe(1);
    expect(standingFactsOf(row({ stuck: true }), FUTURE, NOW).tier).toBe(1);
    expect(standingFactsOf(row(), PAST, NOW).tier).toBe(2);
    expect(standingFactsOf(row(), FUTURE, NOW).tier).toBe(3);
    expect(standingFactsOf(row(), null, NOW).tier).toBe(3);
  });

  it('never reads a finished issue as overdue, blocked, stuck or waiting', () => {
    for (const status of ['closed', 'dropped'] as const) {
      const f = standingFactsOf(
        row({ status, blockedBy: 1, blocks: 1, stuck: true, kind: 'person' }),
        PAST,
        NOW,
      );
      expect(f).toMatchObject({
        overdue: false,
        blocked: false,
        blocking: false,
        stuck: false,
        waiting: 'none',
        tier: 3,
      });
    }
  });

  it('blocking is its own flag, not a tier', () => {
    expect(standingFactsOf(row({ blocks: 2 }), null, NOW)).toMatchObject({
      blocking: true,
      tier: 3,
    });
  });
});

describe('idsMatching', () => {
  const facts = new Map<string, StandingFacts>([
    ['a', standingFactsOf(row({ kind: 'person', blockedBy: 1 }), null, NOW)],
    ['b', standingFactsOf(row({ kind: 'run' }), PAST, NOW)],
    ['c', standingFactsOf(row({ kind: 'person', stuck: true }), null, NOW)],
    ['d', standingFactsOf(row({ kind: 'release' }), FUTURE, NOW)],
  ]);

  it('Waiting on lists exactly the issues of that party (the count is the rows)', () => {
    expect(idsMatching(facts, { waiting: ['person'] })).toEqual(['a', 'c']);
    expect(idsMatching(facts, { waiting: ['running'] })).toEqual(['b']);
    expect(idsMatching(facts, { waiting: ['agent'] })).toEqual([]);
    expect(idsMatching(facts, { waiting: ['release', 'running'] })).toEqual(['b', 'd']);
  });

  it('Needs attention is a union: each flag alone lists its own rows', () => {
    expect(idsMatching(facts, { attention: ['blocked'] })).toEqual(['a']);
    expect(idsMatching(facts, { attention: ['stuck'] })).toEqual(['c']);
    expect(idsMatching(facts, { attention: ['overdue'] })).toEqual(['b']);
    expect(idsMatching(facts, { attention: ['blocked', 'stuck', 'overdue'] })).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('waiting and attention narrow each other', () => {
    expect(idsMatching(facts, { waiting: ['person'], attention: ['stuck'] })).toEqual(['c']);
  });

  it('the order tiers hold the ids of their tier only', () => {
    expect(idsAtTier(facts, 1)).toEqual(['a', 'c']);
    expect(idsAtTier(facts, 2)).toEqual(['b']);
  });
});
