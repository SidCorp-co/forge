// @direct-test-of packages/core/src/support/promise-words.ts
// @direct-test-of packages/core/src/support/promise-days.ts
import { describe, expect, it } from 'vitest';
import said from './promise-words.fixture.json' with { type: 'json' };
import { laterDayPromised } from './promise-words.js';

const WEDNESDAY_9AM = new Date('2026-12-23T02:00:00Z');
const MONDAY_HALF_PAST_MIDNIGHT = new Date('2026-12-27T17:30:00Z');
const read = (text: string) => laterDayPromised(text, WEDNESDAY_9AM);
const pairs = (rows: string[][]) => rows as [string, string][];

describe('a later day promised in words with nothing it waits on (ISS-2042 c2)', () => {
  it.each(pairs(said.dated))('flags %s', (text, day) => {
    expect(read(text)).toBe(day);
  });

  it.each(pairs(said.datedQuiet))('leaves alone %s', (_what, text) => {
    expect(read(text)).toBeNull();
  });
});

describe('a relative or named day is read against the day it was said (REQ-130 BC-7)', () => {
  it.each(pairs(said.named))('flags %s', (text, day) => {
    expect(read(text), `BC-7: a later day said as "${text}" was not read`).toBe(day);
  });

  it.each(pairs(said.namedQuiet))('leaves alone %s', (_what, text) => {
    expect(read(text)).toBeNull();
  });

  it('counts from the local day in Asia/Ho_Chi_Minh, a weekday said on that weekday being the next one', () => {
    const onMonday = (text: string) => laterDayPromised(text, MONDAY_HALF_PAST_MIDNIGHT);
    expect(onMonday(said.tomorrowAlone)).toBe('2026-12-29');
    expect(onMonday("I'll start this on Monday.")).toBe('2027-01-04');
    expect(onMonday(said.nextWeek)).toBe('2027-01-04');
  });
});
