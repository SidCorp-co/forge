// @direct-test-of packages/core/src/issues/record-events/decision-waiter.ts
// ISS-2283 c135 (FB-1824): a dated hold that names no waiter is answered with a warning, and kept.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../call-names.js', () => ({
  projectCallNamesOf: async () => ({
    people: ['Thanh Nguyen', 'Thanh'],
    agents: [],
    outsideAgents: [],
  }),
}));

const { holdWaiterWarnings } = await import('./decision-waiter.js');

const now = new Date('2026-12-30T11:50:00Z');
const fields = (why: string, until = '2027-01-02T09:00Z') => [
  { key: 'decision', value: 'hold' },
  { key: 'why', value: why },
  { key: 'until', value: until },
];
const carryOn = 'Carries on the hold of 2026-12-29T11:40Z; its reason stands.';
const warn = (why: string, status: string, until?: string) =>
  holdWaiterWarnings('p', 'decision', fields(why, until), now, status);

describe('a dated hold that names no waiter is answered at once (c135)', () => {
  it('warns on a bare carry-on, on an open issue and on a parked one', async () => {
    for (const status of ['open', 'needs_info', 'on_hold']) {
      const [w] = await warn(carryOn, status);
      expect(w).toContain('DECISION_HOLD_NAMES_NO_WAITER');
      expect(w).toContain('`waits on <who>`');
      expect(w).toContain('waits only on its date');
      expect(w).toContain('this decision is kept');
    }
  });

  it('says nothing where the hold names its waiter, or its date alone', async () => {
    expect(await warn(`waits on anh Thanh's look on TestFlight. ${carryOn}`, 'open')).toEqual([]);
    expect(await warn(`waits on anh Thanh. ${carryOn}`, 'on_hold')).toEqual([]);
    expect(await warn('waits on no person, only the date: the report expires', 'open')).toEqual([]);
  });

  it('says nothing for a passed date, a condition, a closed issue or another kind', async () => {
    expect(await warn(carryOn, 'open', '2026-12-01')).toEqual([]);
    expect(await warn(carryOn, 'open', 'ISS-9 ships')).toEqual([]);
    expect(await warn(carryOn, 'closed')).toEqual([]);
    expect(await holdWaiterWarnings('p', 'note', fields(carryOn), now, 'open')).toEqual([]);
  });
});
