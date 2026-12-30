/**
 * @direct-test-of packages/core/src/issues/standing.ts
 * @direct-test-of packages/core/src/lib/held-by-decision.ts
 */
import { describe, expect, it } from 'vitest';
import { deriveIssueStanding, type IssueStandingInput } from './standing.js';

const now = new Date('2026-12-10T10:00:00Z');
const parkedAt = new Date('2026-12-05T10:00:00Z');
const decidedAt = new Date('2026-12-08T10:00:00Z');

// ISS-1751 (FB-1057): a parked issue whose question was answered "still waits", with a decision of the
// master holding it until a date to come, read queued on the master with a dueAt a day after the park
// while the master's pass listed it held. The standing and the pass line read one rule.
const answeredPark = (over: Partial<IssueStandingInput> = {}): IssueStandingInput => ({
  status: 'needs_info',
  leftStatus: 'open',
  designOnly: false,
  holdsDependents: false,
  waitingKind: 'needs_resource',
  merged: false,
  mergedSinceReopen: false,
  step: null,
  stepStartedAt: null,
  lease: null,
  inFlight: false,
  runLive: false,
  owesAnswer: false,
  answered: { hold: { reason: 'the key is not issued yet' }, resume: { kind: 'held' } } as never,
  blockedBy: [],
  blocks: [],
  criteria: { total: 1, met: 0, failing: 0, skipped: 0 },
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
  statusSince: parkedAt,
  master: 'serves',
  judge: 'self',
  now,
  ...over,
});

const dated = (until: Date | null, condition: string | null = null) => ({
  at: decidedAt,
  why: 'the key is promised for the 20th',
  until,
  condition,
});

describe('a wait on the master a decision holds reads held, not queued (ISS-1751)', () => {
  it('without a decision it reads on the master with a due date past, the overdue the fix removes', () => {
    const s = deriveIssueStanding(answeredPark());
    expect(s.waitingOn.kind).toBe('master');
    expect(s.times.dueAt).not.toBeNull();
    expect(s.times.stuck?.code).toBe('overdue');
  });

  it('a decision with a date to come names itself and sets no due date', () => {
    const s = deriveIssueStanding(
      answeredPark({ decision: dated(new Date('2026-12-20T00:00:00Z')) }),
    );
    expect(s.attentionGroup).toBe('paused');
    expect(s.waitingOn.kind).toBe('master');
    expect(s.waitingOn.rule).toContain('a decision holds it until 2026-12-20');
    expect(s.times.dueAt).toBeNull();
    expect(s.times.stuck).toBeNull();
  });

  it('a condition holds it the same way, and names the condition', () => {
    const s = deriveIssueStanding(answeredPark({ decision: dated(null, 'the key is issued') }));
    expect(s.attentionGroup).toBe('paused');
    expect(s.waitingOn.rule).toContain('while the key is issued');
  });

  it('a date that has passed reads queued again', () => {
    const s = deriveIssueStanding(
      answeredPark({ decision: dated(new Date('2026-12-09T00:00:00Z')) }),
    );
    expect(s.attentionGroup).not.toBe('paused');
    expect(s.waitingOn.rule).not.toContain('a decision holds it');
  });

  it('a condition naming a date that has passed reads queued again (ISS-2096 c34)', () => {
    const lapsed = dated(null, 'the key is issued, or 2026-12-09, whichever comes first');
    const s = deriveIssueStanding(answeredPark({ decision: lapsed }));
    expect(s.attentionGroup).not.toBe('paused');
    expect(s.waitingOn.rule).not.toContain('a decision holds it');
  });

  it('a decision recorded before the wait began holds nothing', () => {
    const before = {
      ...dated(new Date('2026-12-20T00:00:00Z')),
      at: new Date('2026-12-01T00:00:00Z'),
    };
    const s = deriveIssueStanding(answeredPark({ decision: before }));
    expect(s.attentionGroup).not.toBe('paused');
  });

  it("a wait no one but a person owes is not made the master's by a decision", () => {
    const s = deriveIssueStanding(
      answeredPark({
        answered: {
          hold: { reason: 'waits on the owner', waitsOn: 'owner' },
          resume: { kind: 'held' },
        } as never,
        decision: dated(new Date('2026-12-20T00:00:00Z')),
      }),
    );
    expect(s.waitingOn.rule).not.toContain('a decision holds it');
  });
});

describe('a live dated decision holds the row through a later on_hold park (ISS-2283 c113)', () => {
  const heldAt = new Date('2026-12-29T13:37:38Z');
  const parked = new Date('2026-12-29T22:04:27Z');
  const at = new Date('2026-12-29T22:05:46Z');
  const onHold = (decision: NonNullable<IssueStandingInput['decision']>, when = at) =>
    deriveIssueStanding(
      answeredPark({
        status: 'on_hold',
        answered: null,
        waitingKind: null,
        park: { reason: 'Waits on chuongld for the key; re-read on the 31st', byAgent: true },
        statusSince: parked,
        decision,
        now: when,
      }),
    );
  const until = new Date('2026-12-31T12:00:00Z');

  it('reads held by the decision, not owed to the master, until its date', () => {
    const s = onHold({ at: heldAt, why: 'waits on chuongld', until, condition: null });
    expect(s.attentionGroup).toBe('paused');
    expect(s.waitingOn.rule).toContain('a decision holds it until 2026-12-31');
  });

  it('reads owed to the master again once the date passes', () => {
    const s = onHold(
      { at: heldAt, why: 'waits on chuongld', until, condition: null },
      new Date('2026-12-31T13:00:00Z'),
    );
    expect(s.waitingOn.kind).toBe('master');
    expect(s.waitingOn.rule).not.toContain('a decision holds it');
  });

  it('a decision with neither date nor condition still leaves it on the master', () => {
    const s = onHold({ at: heldAt, why: 'noted', until: null, condition: null });
    expect(s.waitingOn.kind).toBe('master');
    expect(s.waitingOn.rule).not.toContain('a decision holds it');
  });
});
