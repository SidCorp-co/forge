// @direct-test-of scripts/lib/verify-checks.mjs
// @direct-test-of scripts/verify.mjs
// @direct-test-of scripts/merge-check.mjs

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUDGET_SECONDS, CHECKS, cheapChecks, leftToTheFullGate } from './verify-checks.mjs';
import { timeLine } from './verify-report.mjs';

const labels = (list) => list.map((c) => c.label);

describe('the cheap half of the merge gate', () => {
  it('is the same check objects as the whole gate, never a list of its own', () => {
    for (const c of cheapChecks()) expect(CHECKS).toContain(c);
  });

  it('holds the checks that stop the ISS-2018 class of red before the push', () => {
    expect(labels(cheapChecks())).toEqual(
      expect.arrayContaining(['doc-citations', 'honest-costs', 'release-record']),
    );
  });

  it('holds a check that needs only the install, as the two dev was red on at 0.4.0-dev.1132', () => {
    expect(labels(cheapChecks())).toEqual(
      expect.arrayContaining(['teaching-literals', 'hand-kept-inventories']),
    );
    const check = { label: 'x', cmd: ['x'], needs: ['deps'] };
    expect(cheapChecks([check])).toEqual([check]);
  });

  it('leaves out only a check that needs a build, reads results or declares itself slow', () => {
    for (const c of leftToTheFullGate()) {
      const builds = (c.needs ?? []).some((n) => n !== 'deps');
      expect(Boolean(builds || c.readsResults || c.notCheap), c.label).toBe(true);
    }
    expect(leftToTheFullGate().length + cheapChecks().length).toBe(CHECKS.length);
  });
});

describe('the time a run states for itself', () => {
  it('says within or over, against its own budget', () => {
    expect(timeLine('verify', 120, 120)).toContain('verify: 120 s, within the 120 s');
    expect(timeLine('verify', 121, 120)).toContain('verify: 121 s, over the 120 s');
  });

  it('states one for the whole merge-check as well as for each form of verify', () => {
    expect(BUDGET_SECONDS.mergeCheck).toBeGreaterThan(BUDGET_SECONDS.full);
    expect(readFileSync(new URL('../merge-check.mjs', import.meta.url), 'utf8')).toContain(
      'BUDGET_SECONDS.mergeCheck',
    );
  });
});
