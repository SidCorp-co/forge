import { describe, expect, it } from 'vitest';
import { admissibleNotHeld } from './owed-held.js';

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

describe('admissibleNotHeld: a hold by decision never hides a high issue with no date to end it', () => {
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
});
