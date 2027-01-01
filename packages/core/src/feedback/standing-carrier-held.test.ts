/**
 * @direct-test-of packages/core/src/feedback/standing-carrier.ts
 * @direct-test-of packages/core/src/feedback/standing.ts
 */
// ISS-2283 c139 (FB-1903): orvio FB-50 read overdue on the master though its carrier ISS-285 read
// paused by a dated decision; each carrier below is derived as the issue list derives it, then rolled up.
import type { IssueStanding } from '@forge/contracts/issue-standing';
import { saidDisagreements } from '@forge/contracts/said';
import { describe, expect, it } from 'vitest';
import { deriveIssueStanding, type IssueStandingInput } from '../issues/standing.js';
import { carriersOf } from './list-standing.js';
import type { Row } from './read.js';
import { feedbackStandingOf } from './standing.js';

const now = new Date('2027-01-01T04:00:00Z');
const parkedAt = new Date('2026-12-25T09:00:00Z');
const holdUntil = new Date('2027-01-15T00:00:00Z');
const hold = (why: string, until = holdUntil) => ({
  at: new Date('2026-12-28T17:40:00Z'),
  why,
  until,
  condition: null,
});

type Decision = NonNullable<IssueStandingInput['decision']> | null;

const issue = (over: Partial<IssueStandingInput>): IssueStandingInput => ({
  status: 'on_hold',
  leftStatus: 'open',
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
  criteria: { total: 1, met: 0, failing: 0, skipped: 0 },
  requirement: null,
  module: null,
  feedback: [{ key: 'FB-50', dropped: false }],
  branch: null,
  headSha: null,
  owner: null,
  touchedAt: parkedAt,
  releaseApproval: false,
  releaseNoted: true,
  releaseHold: null,
  writers: ['Chuong Le'],
  admins: [],
  withheld: null,
  statusSince: parkedAt,
  master: 'serves',
  judge: 'self',
  now,
  ...over,
});

const iss285ParkedByRunThenHeld = (decision: Decision) =>
  issue({
    park: { reason: 'waits on epod ISS-558 for a test account', byAgent: true },
    decision,
  });

const needsInfoUnaskedHeldOnPerson = (decision: Decision) =>
  issue({ status: 'needs_info', waitingKind: 'needs_decision', decision });

const needsInfoAnsweredHeld = (decision: Decision) =>
  issue({
    status: 'needs_info',
    waitingKind: 'needs_resource',
    answered: {
      hold: { reason: 'the account is not issued yet' },
      resume: { kind: 'held' },
    } as never,
    decision,
  });

const FB_50 = { id: 'fb-50', route: 'issue' } as Row;

function fb50RolledUpOver(own: IssueStanding) {
  const { carrier } = carriersOf(FB_50, {
    carrierStandings: new Map([['iss-285', own]]),
    decidedAt: new Map(),
    master: 'serves',
    clarifications: new Map(),
    routeIssues: new Map([['fb-50', ['iss-285']]]),
    issues: new Map([
      ['iss-285', { key: 'ISS-285', title: 'Sign in with a test account', status: own.state }],
    ]),
  });
  const s = feedbackStandingOf(
    'planned',
    'issue',
    ['ISS-285'],
    'orvio',
    {
      isReporter: false,
      canTriage: false,
      canRoute: false,
      routeAsks: 'feedback.approve',
      canApproveRelease: false,
      canWrite: false,
      canAdmin: false,
    },
    null,
    { masterTriages: false, carrierRelease: null, carrier },
    { since: parkedAt, master: 'serves', now },
  );
  expect(saidDisagreements(s)).toEqual([]);
  return s;
}

describe("a feedback item honours its carrier's dated hold, as the carrier's own standing does (ISS-2283 c139)", () => {
  const shapes = [
    ['parked on_hold by a run, then held (ISS-285)', iss285ParkedByRunThenHeld],
    ['parked at needs_info unasked, held on a named person', needsInfoUnaskedHeldOnPerson],
    ['parked at needs_info answered, held (ISS-1751)', needsInfoAnsweredHeld],
  ] as const;

  for (const [name, shape] of shapes) {
    it(`${name}: reads held until the date, never overdue on the master`, () => {
      const own = deriveIssueStanding(shape(hold('waits on Chuong Le for the epod account')));
      expect(own.attentionGroup).toBe('paused');
      expect(own.times.stuck).toBeNull();

      const s = fb50RolledUpOver(own);
      expect(s.attentionGroup).not.toBe('overdue');
      expect(s.times.stuck).toBeNull();
      expect(s.times.dueAt).toBeNull();
      expect(s.waitingOn.ref).toBe('ISS-285');
      expect(s.waitingOn.says.rule.key).toBe('requirements.rule.heldByDecision');
      expect(s.waitingOn.rule).toContain('ISS-285 carries it');
      expect(s.waitingOn.rule).toContain('a decision holds it until 2027-01-15');
      expect(s.waitingOn.rule.match(/a decision holds it/g)).toHaveLength(1);
      expect(s.waitingOn.act).toMatch(/^held by a decision until 2027-01-15; then /);
    });

    it(`${name}: once the date has passed reads as it did before the hold`, () => {
      const lapsed = hold('waits on Chuong Le', new Date('2026-12-31T00:00:00Z'));
      const s = fb50RolledUpOver(deriveIssueStanding(shape(lapsed)));
      expect(s.waitingOn.rule).not.toContain('a decision holds it');
      expect(s.times.stuck?.code).toBe('overdue');
    });
  }

  it('a carrier parked with no hold still reads overdue on the master, as today', () => {
    const s = fb50RolledUpOver(deriveIssueStanding(iss285ParkedByRunThenHeld(null)));
    expect(s.waitingOn).toMatchObject({ kind: 'agent', who: 'Master', ref: 'ISS-285' });
    expect(s.waitingOn.act).toMatch(/^resume once: /);
    expect(s.waitingOn.says.rule.key).toBe('feedback.rule.carrierWaits');
    expect(s.attentionGroup).toBe('overdue');
    expect(s.times.stuck?.code).toBe('overdue');
  });
});
