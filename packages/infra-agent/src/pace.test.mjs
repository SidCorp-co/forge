// @direct-test-of packages/infra-agent/src/pace.mjs

import { describe, expect, it } from 'vitest';
import { IDLE_MAX_SECONDS, waitSeconds } from './pace.mjs';

const base = { pollSeconds: 5, idlePasses: 0, passMs: 200, failed: false };

describe('the wait between passes (ISS-2162)', () => {
  it('stays at pollSeconds while passes find work and core answers fast', () => {
    expect(waitSeconds(base)).toBe(5);
  });

  it('doubles per idle pass and stops at the cap, so seven idle projects are not read every 5 s', () => {
    expect([1, 2, 3, 10].map((idlePasses) => waitSeconds({ ...base, idlePasses }))).toEqual([10, 20, IDLE_MAX_SECONDS, IDLE_MAX_SECONDS]);
  });

  it('waits at least twice a slow pass, and backs off a failed one', () => {
    expect(waitSeconds({ ...base, passMs: 12_000 })).toBe(24);
    expect(waitSeconds({ ...base, passMs: 90_000 })).toBe(IDLE_MAX_SECONDS);
    expect(waitSeconds({ ...base, failed: true })).toBe(10);
  });

  it('never waits less than a configured pollSeconds above the cap', () => {
    expect(waitSeconds({ ...base, pollSeconds: 60, idlePasses: 3 })).toBe(60);
  });
});
