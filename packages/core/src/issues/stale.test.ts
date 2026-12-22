// @direct-test-of packages/core/src/issues/stale.ts
import { describe, expect, it } from 'vitest';
import { heldByDecision, namesWhatItWaitsOn } from './stale.js';

const now = new Date('2026-12-17T10:00:00Z');
const day = (n: number) => new Date(now.getTime() + n * 86_400_000);

describe('a decision that holds an issue until a date (ISS-1863)', () => {
  it('holds while its date is still to come', () => {
    expect(heldByDecision([{ issueId: 'a', until: day(2) }], now)).toEqual(new Set(['a']));
  });

  it('holds nothing once its date passed, or where it names a condition or no date', () => {
    expect(
      heldByDecision(
        [
          { issueId: 'a', until: day(-1) },
          { issueId: 'b', until: null },
        ],
        now,
      ),
    ).toEqual(new Set());
  });

  it('reads only the newest decision of an issue: a later one that has lapsed frees it', () => {
    // newest first, as reasonedDecisionsOn returns them
    expect(
      heldByDecision(
        [
          { issueId: 'a', until: day(-1) },
          { issueId: 'a', until: day(5) },
        ],
        now,
      ),
    ).toEqual(new Set());
  });
});

describe('which dated decision may hide an unblocked issue (ISS-2072)', () => {
  const d = (why: string, condition: string | null = null) => ({
    condition,
    decision: null,
    why,
  });

  it("does not take a master's own queue date for a blocker", () => {
    expect(namesWhatItWaitsOn(d('nothing blocks it, no run declared: queue place 7 of 18'))).toBe(
      false,
    );
  });

  it('does not take a mere mention of the owner for a wait on a person', () => {
    expect(
      namesWhatItWaitsOn(
        d("nothing blocks it, no run declared: the owner's room-repeat deliverable"),
      ),
    ).toBe(false);
  });

  it('takes a named person or a condition for one', () => {
    expect(namesWhatItWaitsOn(d('the owner decides on the production role'))).toBe(true);
    expect(namesWhatItWaitsOn(d('waits on the orchestrator for the key'))).toBe(true);
    expect(namesWhatItWaitsOn(d('waits on the vendor release', 'vendor ships'))).toBe(true);
  });
});

describe('the newest decision speaks for the issue, and a denial is no wait (ISS-2072)', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  const future = new Date('2026-12-30T00:00:00Z');
  const dec = (issueId: string, why: string, until: Date | null) => ({
    issueId,
    until,
    condition: null,
    decision: null,
    why,
  });

  it('takes "no person owes an answer" for no wait', () => {
    expect(
      namesWhatItWaitsOn(dec('a', 'nothing blocks it and no person owes an answer', future)),
    ).toBe(false);
  });

  it('lets a newer decision that names no wait free an issue an older one held', () => {
    const newestFirst = [
      dec('a', 'queued, not dispatched', future),
      dec('a', 'waits on the owner for the key', future),
    ];
    expect(heldByDecision(newestFirst, now, namesWhatItWaitsOn)).toEqual(new Set());
    expect(heldByDecision(newestFirst.slice(1), now, namesWhatItWaitsOn)).toEqual(new Set(['a']));
  });
});

describe('a dated hold ends the stale flag (ISS-1863 c3, ISS-1855)', () => {
  const d = (decision: string) => ({ condition: null, decision, why: '' });
  it('takes "Hold; do not build" for a wait, and a bare queue note for none', () => {
    expect(
      namesWhatItWaitsOn(d('Hold; do not build. The owner said not to start before he opens it')),
    ).toBe(true);
    expect(namesWhatItWaitsOn(d('queued for a free builder slot; no person owes an answer'))).toBe(
      false,
    );
  });
});
