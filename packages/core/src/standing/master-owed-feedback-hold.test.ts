import { describe, expect, it } from 'vitest';
import { itemHeld } from './master-owed.js';

// @direct-test-of packages/core/src/standing/master-owed.ts

const decidedAt = new Date('2026-12-26T02:00:00Z');
const dated = {
  at: decidedAt,
  why: 'waits on the next gwork release',
  until: new Date('2026-12-29T00:00:00Z'),
  condition: null,
};
const landing1 = new Date('2026-12-26T05:00:00Z');
const landing2 = new Date('2026-12-26T09:00:00Z');
const now = new Date('2026-12-26T10:00:00Z');

describe('FB-1540: a decision on a feedback item holds it off the line whatever its carrier does', () => {
  it('stays held through two landings of its carrier, each of which restarts the item wait', () => {
    expect(itemHeld('feedback', dated, decidedAt, now)).not.toBeNull();
    expect(itemHeld('feedback', dated, landing1, now)).not.toBeNull();
    expect(itemHeld('feedback', dated, landing2, now)).toEqual({
      why: dated.why,
      until: 'until 2026-12-29',
    });
  });

  it('lapses on its date', () => {
    expect(itemHeld('feedback', dated, landing2, new Date('2026-12-29T01:00:00Z'))).toBeNull();
  });

  it('a condition holds through the landings too, and ends at the item own next move', () => {
    const conditional = { ...dated, until: null, condition: 'ISS-584 ships' };
    const triaged = new Date('2026-12-26T01:00:00Z');
    expect(itemHeld('feedback', conditional, landing2, now, triaged)).not.toBeNull();
    expect(itemHeld('feedback', conditional, landing2, now, landing1)).toBeNull();
    expect(itemHeld('feedback', conditional, landing2, now), 'never triaged: its wait').toBeNull();
  });

  it('an issue keeps its rule: a decision older than its wait holds nothing', () => {
    expect(itemHeld('issue', dated, landing2, now)).toBeNull();
  });
});
