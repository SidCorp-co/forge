import { describe, expect, it } from 'vitest';
import { feedbackStandingOf, revisionStageOf, type StandingViewer } from './standing.js';

/** When the times read: a master serves, so no wait here reads stuck by the master alone. */
const AT = {
  since: new Date('2026-10-01T00:00:00Z'),
  master: 'serves' as const,
  now: new Date('2026-10-02T00:00:00Z'),
};
const NO_STANDING_FACTS = { masterTriages: false, carrierRelease: null };

const reader: StandingViewer = {
  isReporter: false,
  canTriage: false,
  canRoute: false,
  routeAsks: 'feedback.approve' as const,
  canApproveRelease: false,
  canWrite: false,
  canAdmin: false,
};

const planned = (stage: Parameters<typeof revisionStageOf>[0]) =>
  feedbackStandingOf(
    'planned',
    'revision',
    [],
    'Reporter',
    reader,
    revisionStageOf(stage),
    NO_STANDING_FACTS,
    AT,
  ).waitingOn;

describe('a revision-routed item waits on whoever owes the next act of its revision', () => {
  it('waits on a person while the proposal is undecided', () => {
    const w = planned({
      status: 'proposed',
      revisionState: null,
      delivered: false,
      requirement: 'REQ-1',
      revision: null,
    });
    expect(w.kind).toBe('person');
    expect(w.act).toBe('be accepted');
  });

  it('names the accept of the proposed revision the suggestion accept wrote as the act owed', () => {
    const w = planned({
      status: 'accepted',
      revisionState: 'proposed',
      delivered: false,
      requirement: 'REQ-1',
      revision: 2,
    });
    expect(w.kind).toBe('person');
    expect(w.who).toBe('BA or owner');
    expect(w.act).toBe('accept revision 2 of REQ-1');
    expect(w.ref).toBe('REQ-1');
  });

  it('names its author proposing a revision a signer returned to draft', () => {
    const w = planned({
      status: 'accepted',
      revisionState: 'draft',
      delivered: false,
      requirement: 'REQ-1',
      revision: 2,
    });
    expect(w.kind).toBe('person');
    expect(w.act).toBe('propose revision 2 of REQ-1');
  });

  it('waits on the delivering work, not a person, once the revision is current', () => {
    const w = planned({
      status: 'accepted',
      revisionState: 'current',
      delivered: false,
      requirement: 'REQ-1',
      revision: 2,
    });
    expect(w.kind).toBe('issue');
    expect(w.who).toBe('REQ-1 r2');
    expect(w.act).toBe('be delivered');
    expect(w.ref).toBe('REQ-1');
    expect(w.rule).not.toContain('accepted and delivered');
  });

  it('says no proposal carries it where none is read, never that one waits to be accepted (FB-1756)', () => {
    expect(revisionStageOf(null)).toEqual({ stage: 'none' });
    for (const revision of [null, revisionStageOf(null)]) {
      const w = feedbackStandingOf(
        'planned',
        'revision',
        [],
        'Reporter',
        reader,
        revision,
        NO_STANDING_FACTS,
        AT,
      ).waitingOn;
      expect(w.act).not.toBe('be accepted');
      expect(w.rule).toContain('no revision proposal carries it');
    }
  });

  it("follows its requirement's hold: waiting until its date, owed by nobody, never overdue (FB-1756)", () => {
    const late = { ...AT, now: new Date('2026-12-30T00:00:00Z') };
    const stage = revisionStageOf({
      status: 'proposed',
      revisionState: null,
      delivered: false,
      requirement: 'REQ-54',
      revision: null,
    });
    const free = feedbackStandingOf(
      'planned',
      'revision',
      [],
      'R',
      reader,
      stage,
      NO_STANDING_FACTS,
      late,
    );
    expect(Date.parse(free.times.dueAt ?? '')).toBeLessThan(late.now.getTime());
    const held = feedbackStandingOf(
      'planned',
      'revision',
      [],
      'R',
      { ...reader, canRoute: true },
      stage,
      {
        ...NO_STANDING_FACTS,
        requirementHeld: {
          key: 'REQ-54',
          why: 'pilot install not urgent',
          until: 'until 2027-01-28',
        },
      },
      late,
    );
    expect(held.waitingOn.act).toContain('held by a decision until 2027-01-28');
    expect(held.waitingOn.rule).toContain('pilot install not urgent');
    expect(held.waitingOn.dueAt).toBeNull();
    expect([held.times.dueAt, held.times.stuck]).toEqual([null, null]);
    expect(held.attentionGroup).not.toBe('needs_you');
  });
});
