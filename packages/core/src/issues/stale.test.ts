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

describe('a dated decision that names whose act it waits for (ISS-1855 c1)', () => {
  const d = (why: string) => ({ condition: null, decision: null, why });

  it('takes "not to start before he opens it" for a wait, a denial in front of it or not', () => {
    expect(
      namesWhatItWaitsOn(
        d('Hold; do not build. The owner took it back and said not to start before he opens it'),
      ),
    ).toBe(true);
    expect(namesWhatItWaitsOn(d('held until the owner answers'))).toBe(true);
    expect(namesWhatItWaitsOn(d('not started before the queue empties'))).toBe(false);
  });

  it("takes a member of the project by name, and no other word's part", () => {
    expect(namesWhatItWaitsOn(d('waits on Tuyen for the invoice'), ['Tuyen'])).toBe(true);
    expect(namesWhatItWaitsOn(d('waits on Tuyen for the invoice'))).toBe(false);
    expect(namesWhatItWaitsOn(d('waits on Tuyenphong to finish'), ['Tuyen'])).toBe(false);
  });
});

describe('"owner rule" is a noun, not a wait on the owner (ISS-1855 c1, ISS-2088)', () => {
  const d = (why: string) => ({ condition: null, decision: null, why });

  it('does not take a queue note that cites an owner rule for a wait', () => {
    expect(
      namesWhatItWaitsOn(d('nothing blocks it, no run declared; per the owner rule queue place 4')),
    ).toBe(false);
  });

  it('still takes the owner ruling, or waiting on the owner ruling, for a wait', () => {
    expect(namesWhatItWaitsOn(d('waits on the owner ruling for the key'))).toBe(true);
    expect(namesWhatItWaitsOn(d('the owner rules on the production role'))).toBe(true);
    expect(namesWhatItWaitsOn(d('needs the owner to rule on it'))).toBe(true);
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
