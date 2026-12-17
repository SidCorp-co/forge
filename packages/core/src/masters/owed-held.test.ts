import { describe, expect, it } from 'vitest';
import { admissibleNotHeld, holdNotes, holdOffOf } from './owed-held.js';

// ISS-1706: a project's two high issues sat with no master for hours. Activity listed them as next,
// but the master's own read dropped them because a decision of a prior master held each by a
// condition, which only a master settles, so the box said nothing_owed and placed none.
// @direct-test-of packages/core/src/standing/master-owed.ts

const row = (issueId: string, priority: string | null) => ({
  issueId,
  issueKey: `ISS-${issueId}`,
  projectId: 'p',
  title: null,
  description: null,
  priority,
  category: null,
  status: 'open',
  ageMinutes: 1,
  relations: [],
  mergedAt: null,
  branch: null,
  pullRequests: [],
});

describe('admissibleNotHeld: what a hold by decision withholds (ISS-1706, ISS-1888)', () => {
  const items = [row('88', 'high'), row('89', 'critical'), row('90', 'medium'), row('91', 'high')];

  it('keeps a high or critical issue a condition holds, and withholds a medium one', () => {
    const standings = {
      heldIssues: new Set(['88', '89', '90']),
      conditionHeldIssues: new Set(['88', '89', '90']),
    };
    expect(admissibleNotHeld(items, standings).map((a) => a.issueId)).toEqual(['88', '89', '91']);
  });

  it('still withholds a high issue a dated decision holds, until its date', () => {
    const standings = { heldIssues: new Set(['88']), conditionHeldIssues: new Set<string>() };
    expect(admissibleNotHeld(items, standings).map((a) => a.issueId)).toEqual(['89', '90', '91']);
  });

  it('never withholds a critical issue a dated decision holds, and notes the hold on it', () => {
    const holds = new Map([
      ['89', { decision: 'Wait.', why: 'freeze', until: '2026-12-18', condition: null }],
    ]);
    const standings = {
      heldIssues: new Set(['89']),
      conditionHeldIssues: new Set<string>(),
      holds,
    };
    const kept = holdNotes(admissibleNotHeld(items, standings), standings);
    expect(kept.map((a) => a.issueId)).toEqual(['88', '89', '90', '91']);
    expect(kept.find((a) => a.issueId === '89')?.holdNote).toContain('until 2026-12-18');
    expect(kept.find((a) => a.issueId === '88')?.holdNote).toBeUndefined();
  });
});

describe('holdOffOf: the same rule, handed to the read to apply before its limit (ISS-1890)', () => {
  it('names dated holds kept where critical and condition holds kept where critical or high', () => {
    const standings = {
      heldIssues: new Set(['a', 'b']),
      conditionHeldIssues: new Set(['b']),
    };
    expect(holdOffOf(standings)).toEqual([
      { ids: ['a'], keeps: ['critical'] },
      { ids: ['b'], keeps: ['critical', 'high'] },
    ]);
  });
});
