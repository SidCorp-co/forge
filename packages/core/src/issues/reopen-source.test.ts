/**
 * @direct-test-of packages/core/src/issues/standing.ts
 * @direct-test-of packages/core/src/issues/reopen-source.ts
 */
import type { IssueStatus } from '@forge/contracts/issue-machine';
import { saidDisagreements } from '@forge/contracts/said';
import { describe, expect, it } from 'vitest';
import { reopenSourceLead, reopenSourceOf } from './reopen-source.js';
import {
  deriveIssueStanding as deriveIssueStanding_,
  type IssueStandingInput,
} from './standing.js';

/** Every sentence the producer said agrees with the English beside it (`saidDisagreements`). */
const checked = <T>(v: T): T => {
  expect(saidDisagreements(v)).toEqual([]);
  return v;
};
const deriveIssueStanding = ((...a: Parameters<typeof deriveIssueStanding_>) =>
  checked(deriveIssueStanding_(...a))) as typeof deriveIssueStanding_;

const now = new Date('2026-10-09T14:20:00Z');

const input = (
  status: IssueStatus,
  over: Partial<IssueStandingInput> = {},
): IssueStandingInput => ({
  status,
  leftStatus: null,
  designOnly: false,
  holdsDependents: false,
  waitingKind: null,
  merged: false,
  mergedSinceReopen: false,
  step: null,
  stepStartedAt: null,
  lease: null,
  inFlight: false,
  runLive: false,
  owesAnswer: false,
  blockedBy: [],
  blocks: [],
  criteria: { total: 2, met: 2, failing: 0, skipped: 0 },
  requirement: null,
  module: null,
  feedback: [],
  branch: null,
  headSha: null,
  owner: null,
  touchedAt: now,
  releaseApproval: false,
  releaseNoted: true,
  releaseHold: null,
  writers: [],
  admins: [],
  withheld: null,
  statusSince: now,
  master: 'serves',
  judge: 'self',
  now,
  ...over,
});

// ISS-2144 c3: a reconcile's bulk reopen and a verdict's read differently on the row.
describe('a reopened issue names who sent it back', () => {
  const VERDICT = '1a2b3c4d-1111-4222-8333-444455556666';
  const reconcile = reopenSourceOf(
    `${reopenSourceLead({ kind: 'reconcile', id: 'ISS-1989' })}: criterion 1 stands judged short. rule`,
  );
  const verdict = reopenSourceOf(
    `${reopenSourceLead({ kind: 'verdict', id: VERDICT })}: criterion 2 failed. rule`,
  );

  it('reads each source from the lead its move wrote', () => {
    expect(reconcile).toBe('reconcile ISS-1989');
    expect(verdict).toBe('verdict 1a2b3c4d');
    expect(reopenSourceOf(`${reopenSourceLead({ kind: 'release_check', id: null })}: x`)).toBe(
      'release check',
    );
  });

  it('names no source for a reopen it did not write', () => {
    expect(reopenSourceOf('Reopened — moved from in_progress: run_session_ended')).toBeNull();
    expect(reopenSourceOf(null)).toBeNull();
  });

  it('puts the source on the row, and a reconcile row differs from a verdict row', () => {
    const rule = (by: string | null) =>
      deriveIssueStanding(input('reopen', { reopenedBy: by })).waitingOn.rule;
    expect(rule(reconcile)).toContain('reconcile ISS-1989');
    expect(rule(verdict)).toContain('verdict 1a2b3c4d');
    expect(rule(reconcile)).not.toEqual(rule(verdict));
    expect(rule(null)).toBe('sent back with a reason; a master takes it again');
  });
});
