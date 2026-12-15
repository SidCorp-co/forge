/**
 * ISS-1835: a project asking no release approval and naming no branch production deploys from is
 * delivered by its landing, so a recorded landing reads shipped and the newest serves; a project that
 * asks approval or declares production's branch reads a landing as before.
 *
 * @direct-test-of packages/core/src/release-batch/versions.ts
 * @direct-test-of packages/core/src/release-batch/version-store.ts
 */
import { describe, expect, it } from 'vitest';
import { RELEASE_RECORD_SOURCE } from './claim-conflicts.js';
import { LANDED_VERIFICATION } from './landed-build.js';
import { servingRelease } from './version-store.js';
import { landedOffProduction, landingDelivers, versionStatus } from './versions.js';

const landedMeta = {
  source: RELEASE_RECORD_SOURCE,
  verification: LANDED_VERIFICATION,
  branch: 'dev',
};
const run = { status: 'completed', releasedAt: new Date(), metadata: landedMeta } as Parameters<
  typeof versionStatus
>[0];

describe('landingDelivers', () => {
  it('is true only with no approval asked and no branch production deploys from', () => {
    expect(landingDelivers(false, null)).toBe(true);
    expect(landingDelivers(true, null)).toBe(false);
    expect(landingDelivers(false, 'main')).toBe(false);
    expect(landingDelivers(true, 'main')).toBe(false);
  });
});

describe('a recorded landing', () => {
  it('reads shipped where the landing is the delivery', () => {
    expect(versionStatus(run, null, false, null)).toBe('shipped');
    expect(landedOffProduction(landedMeta, null, landingDelivers(false, null))).toBeNull();
  });

  it('reads landed as before where approval is asked or production names a branch', () => {
    expect(versionStatus(run, null, true, null)).toBe('landed');
    expect(versionStatus(run, null, false, 'main')).toBe('landed');
    expect(landedOffProduction(landedMeta, 'main', false)).toBe('dev');
  });

  it('reads shipped on the branch production deploys from, whatever the rule', () => {
    expect(versionStatus(run, null, false, 'dev')).toBe('shipped');
  });
});

describe('servingRelease', () => {
  const stamped = [
    { version: '3.38.0', metadata: landedMeta },
    { version: '3.39.0', metadata: landedMeta },
    { version: '3.36.731', metadata: landedMeta },
  ];

  it('names the newest landed release where the landing delivers', () => {
    expect(servingRelease(stamped, null, true)?.version).toBe('3.39.0');
  });

  it('names none where the landing does not deliver (as before)', () => {
    expect(servingRelease(stamped, null, false)).toBeNull();
    expect(servingRelease(stamped, 'main')).toBeNull();
  });
});
