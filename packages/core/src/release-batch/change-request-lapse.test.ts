import { describe, expect, it } from 'vitest';

const { lapseOf, RETURNED_RELEASE_LAPSE_MS } = await import('./change-request-lapse.js');

const now = new Date('2026-12-24T12:00:00Z');
const base = { now, rosterHolding: 2, rosterSize: 2, decidedAt: null } as const;
const ago = (ms: number) => new Date(now.getTime() - ms);

describe('lapseOf: when a change-request release stops waiting on its owner', () => {
  it('an undecided request is the owner wait: never ended, even with no roster left', () => {
    expect(lapseOf({ ...base, decision: 'pending' })).toBeNull();
    expect(lapseOf({ ...base, decision: 'pending', rosterHolding: 0 })).toBeNull();
  });
  it('an accepted release with its roster held keeps waiting for the merges', () => {
    expect(lapseOf({ ...base, decision: 'approved', decidedAt: ago(9e9) })).toBeNull();
  });
  it('a return is answered inside the bound and lapses at it', () => {
    const r = (ms: number) => lapseOf({ ...base, decision: 'returned', decidedAt: ago(ms) });
    expect(r(RETURNED_RELEASE_LAPSE_MS - 1)).toBeNull();
    expect(r(RETURNED_RELEASE_LAPSE_MS)?.kind).toBe('declined');
  });
  it('a roster nobody holds is superseded, accepted or returned', () => {
    expect(lapseOf({ ...base, decision: 'approved', rosterHolding: 0 })?.kind).toBe('superseded');
    expect(lapseOf({ ...base, decision: null, rosterHolding: 0 })?.kind).toBe('superseded');
  });
  it('a release naming no roster is not read as superseded', () => {
    expect(lapseOf({ ...base, decision: 'approved', rosterHolding: 0, rosterSize: 0 })).toBeNull();
  });
});
