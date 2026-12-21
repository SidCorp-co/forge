// @direct-test-of scripts/lib/verify-checks.mjs
// @direct-test-of scripts/verify.mjs
//
// What `pnpm verify --cheap` runs (ISS-2028, REQ-140 BC-4): the one checks list, filtered, never a
// second list; the checks that catch a red before the push are in it, and the ones that need a
// build, another check's result or cargo are not.

import { describe, expect, it } from 'vitest';
import { CHECKS, cheapChecks } from './verify-checks.mjs';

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

  it('holds out a check that needs an install or build, reads results, or runs cargo', () => {
    const cheap = cheapChecks();
    for (const c of CHECKS) {
      const heavy = c.needs?.length > 0 || c.readsResults || c.notCheap;
      expect(cheap.includes(c), c.label).toBe(!heavy);
    }
    expect(labels(cheap)).not.toContain('archmap');
    expect(labels(cheap)).not.toContain('conformance audit');
  });
});
