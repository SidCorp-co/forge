/** @direct-test-of packages/core/src/devices/machine-hold.ts */
import { describe, expect, it } from 'vitest';
import { holdIsLive } from './machine-hold.js';

describe('holdIsLive', () => {
  const now = new Date('2026-12-23T10:00:00Z');
  it('is live while the end time is ahead', () => {
    expect(holdIsLive(new Date('2026-12-23T10:00:01Z'), now)).toBe(true);
  });
  it('is free at its end time and after', () => {
    expect(holdIsLive(now, now)).toBe(false);
    expect(holdIsLive(new Date('2026-12-23T09:00:00Z'), now)).toBe(false);
  });
});
