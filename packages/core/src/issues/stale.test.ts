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
