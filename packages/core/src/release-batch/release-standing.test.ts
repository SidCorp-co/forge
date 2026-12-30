/**
 * A release's standing is read with what the master recorded on it (ISS-1770, ISS-1768, ISS-1716,
 * ISS-1703, ISS-1318) and with whether a pending approval ask holds anything (ISS-1537).
 *
 * @direct-test-of packages/core/src/release-batch/release-standing.ts
 * @direct-test-of packages/core/src/release-batch/release-view.ts
 * @direct-test-of packages/core/src/release-batch/master-owed-acts.ts
 */
import { describe, expect, it } from 'vitest';
import { waitNamesMaster } from '../lib/master-wait.js';
import { releaseOwesOf } from './release-owes.js';
import {
  heldDraft,
  holdingAt,
  type ReleaseStandingRecord,
  readReleaseStanding,
  releaseStandingBodySchema,
} from './release-standing.js';
import { turnOf } from './release-view.js';

const POLICY = {
  strict: false,
  gates: {
    agree: false,
    revisions: false,
    breakdown: false,
    admit: false,
    accept: false,
    designs: false,
    triage: true,
  },
  releaseApproval: false,
};
const NOW = new Date('2026-12-16T00:00:00Z');
const NONE: ReleaseStandingRecord = { settled: null, hold: null, promoted: null };
const BY = { userId: 'u', agency: 'agent', isAdmin: false, mayApprove: false } as const;

const landed = (standing: ReleaseStandingRecord | null, over: object = {}) =>
  turnOf({
    state: 'landed',
    version: '0.2.0',
    projectId: 'p1',
    runId: 'r1',
    merges: null,
    landedOn: 'release/stg',
    required: false,
    production: true,
    approval: null,
    approvers: [],
    admins: ['Ada'],
    owes: releaseOwesOf(POLICY, []),
    viewer: BY,
    gates: [],
    inFlight: null,
    testing: null,
    standing,
    now: NOW,
    ...over,
  });

const HOLD = (over: Partial<NonNullable<ReleaseStandingRecord['hold']>> = {}) => ({
  settled: null,
  promoted: null,
  hold: {
    act: 'standing.act.reviewAndPromote',
    why: 'ISS-246 ships first',
    until: '2026-12-20T00:00:00.000Z',
    condition: null,
    actor: 'u',
    at: '2026-12-15T00:00:00.000Z',
    ...over,
  },
});

describe('a landed release the master settled', () => {
  it('waits on the master to promote with nothing recorded (the wait the issues describe)', () => {
    const t = landed(NONE);
    expect(waitNamesMaster(t.waitingOn)).toBe(true);
    expect(t.waitingOn.act).toContain('review 0.2.0 and promote');
  });

  it('reads done, naming the later release, once superseded', () => {
    const t = landed({
      hold: null,
      promoted: null,
      settled: { kind: 'superseded', by: '0.38.0', why: 'shipped in 0.38.0', actor: 'u', at: 'x' },
    });
    expect(t.attentionGroup).toBe('done');
    expect(waitNamesMaster(t.waitingOn)).toBe(false);
    expect(t.waitingOn.rule).toContain('superseded by 0.38.0');
  });

  it('reads done once declared live in production', () => {
    const t = landed({
      hold: null,
      promoted: null,
      settled: {
        kind: 'live',
        why: 'MR !5020 served',
        evidence: 'curl /version',
        actor: 'u',
        at: 'x',
      },
    });
    expect(t.attentionGroup).toBe('done');
    expect(t.waitingOn.rule).toContain('declared live in production');
  });
});

describe("the owner's go to promote a landed release (ISS-1724)", () => {
  it('turns the wait to the record of its deploy, naming the go', () => {
    const t = landed({
      settled: null,
      hold: null,
      promoted: {
        actor: 'u',
        at: 'x',
        cited: { message: 'm1', thread: 't1', rid: 'r1' },
        carried: [],
      },
    });
    expect(t.waitingOn.says.rule.key).toBe('releases.rule.landedPromotionGiven');
    expect(t.waitingOn.says.act.key).toBe('standing.act.recordRelease');
  });

  it('is still owed where no go was given', () => {
    expect(landed(NONE).waitingOn.says.rule.key).toBe('releases.rule.landedOwesPromotion');
  });
});

describe('a hold on the act a release waits on', () => {
  it('keeps the wait, says why, and marks it held while the date has not come', () => {
    const t = landed(HOLD());
    expect(t.waitingOn.rule).toContain('a decision holds it until 2026-12-20: ISS-246 ships first');
    expect(t.waitingOn.says.rule.key).toBe('releases.rule.heldByDecision');
  });

  it('asks again once its date has passed, as an unheld release is', () => {
    const t = landed(HOLD({ until: '2026-12-15T00:00:00.000Z' }));
    expect(t.waitingOn.says.rule.key).toBe('releases.rule.landedOwesPromotion');
  });

  it('holds while a condition stands, with no clock to end it', () => {
    const t = landed(HOLD({ until: null, condition: 'ISS-246 ships' }));
    expect(t.waitingOn.rule).toContain('a decision holds it while ISS-246 ships');
  });

  it('holds the act it was recorded on and no other', () => {
    const t = landed(HOLD({ act: 'standing.act.cut' }));
    expect(t.waitingOn.says.rule.key).toBe('releases.rule.landedOwesPromotion');
  });
});

describe('a held draft an issue joins (ISS-2279 c10)', () => {
  const base = landed(NONE);
  const act = base.waitingOn.says.act.key;
  const hold = (over: object) => HOLD({ act, ...over }).hold;

  it('keeps the wait held while nothing joined', () => {
    const t = heldDraft(base, hold({ until: null, condition: 'ISS-246 ships' }), [], NOW);
    expect(t.waitingOn.says.rule.key).toBe('releases.rule.heldByDecision');
  });

  it('brings the wait back naming the joiner, under a condition as under a date', () => {
    for (const over of [{ until: null, condition: 'ISS-246 ships' }, {}]) {
      const t = heldDraft(base, hold(over), ['ISS-9'], NOW);
      expect(t.waitingOn.says.rule.key).toBe('releases.rule.joinedSinceHold');
      expect(t.waitingOn.rule).toContain('ISS-9 joined after the hold');
    }
  });
});

describe('a pending approval ask where none is owed (ISS-1537)', () => {
  const asked = (over: object) =>
    turnOf({
      state: 'awaiting_approval',
      version: '0.80.0',
      projectId: 'p1',
      runId: 'r1',
      merges: null,
      landedOn: null,
      required: true,
      approval: {
        decision: null,
        requestedBy: { id: 'u', name: 'Bo', kind: 'agent' },
        reason: null,
      },
      approvers: [{ id: 'u2', name: 'Bea', kind: 'human' }],
      admins: ['Ada'],
      owes: releaseOwesOf(POLICY, []),
      viewer: BY,
      gates: [],
      inFlight: null,
      testing: null,
      ...over,
    });

  it('waits on an approver where the gate is enforced', () => {
    const t = asked({ approvalEnforced: true });
    expect(t.waitingOn).toMatchObject({ kind: 'person' });
  });

  it('waits on the master next attempt, naming the ask optional, where the gate is not enforced', () => {
    const t = asked({ approvalEnforced: false });
    expect(waitNamesMaster(t.waitingOn)).toBe(true);
    expect(t.waitingOn.rule).toContain('the ask is optional');
  });

  it('waits on the master where approval is not required at all', () => {
    const t = asked({ required: false, approvalEnforced: true });
    expect(waitNamesMaster(t.waitingOn)).toBe(true);
  });
});

describe('the standing a run keeps', () => {
  it('is read back as written and is none where nothing was written', () => {
    expect(readReleaseStanding({})).toEqual(NONE);
    const hold = HOLD().hold;
    expect(readReleaseStanding({ standing: { hold } }).hold).toEqual(hold);
  });

  it('holds only while its date is to come or its condition stands', () => {
    expect(holdingAt(HOLD().hold, NOW)).toMatchObject({ until: 'until 2026-12-20' });
    expect(holdingAt(HOLD({ until: '2026-12-01T00:00:00.000Z' }).hold, NOW)).toBeNull();
    expect(holdingAt(HOLD({ until: null, condition: null }).hold, NOW)).toBeNull();
  });
});

describe('the decision body', () => {
  const parse = (b: unknown) => releaseStandingBodySchema.safeParse(b).success;
  it('takes each of the four decisions and refuses any other shape by its schema', () => {
    expect(parse({ decision: 'supersede', by: '0.38.0', why: 'carried' })).toBe(true);
    expect(parse({ decision: 'live', why: 'served', evidence: 'curl returned 0.2.0' })).toBe(true);
    expect(parse({ decision: 'hold', why: 'wait', until: '2026-12-20' })).toBe(true);
    expect(parse({ decision: 'lift', why: 'done' })).toBe(true);
    expect(parse({ decision: 'supersede', why: 'carried' })).toBe(false);
    expect(parse({ decision: 'hold', why: 'wait', until: 'next week' })).toBe(false);
    expect(parse({ decision: 'close', why: 'x' })).toBe(false);
    expect(parse({ decision: 'lift', why: 'x', extra: 1 })).toBe(false);
  });
});
