// @direct-test-of packages/core/src/issues/stale.ts
import { describe, expect, it } from 'vitest';
import { heldByDecision } from './stale.js';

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
