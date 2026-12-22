// @direct-test-of packages/core/src/support/promise-flag.ts
import { describe, expect, it } from 'vitest';
import { laterDayInWords } from './promise-flag.js';

const now = new Date('2026-12-22T03:00:00Z');

describe('a later day written in an ask (ISS-2042 c2)', () => {
  it('flags "em lam 24/12" and a dated year, not today, a past day or a price', () => {
    expect(laterDayInWords('em lam 24/12', now)).toBe('2026-12-24');
    expect(laterDayInWords('xong 3/1/2027', now)).toBe('2027-01-03');
    expect(laterDayInWords('em lam 22/12 cho ban', now)).toBeNull();
    expect(laterDayInWords('done 21/12', now)).toBeNull();
    expect(laterDayInWords('ratio 1/2000 of 500/1000', now)).toBeNull();
  });
});
