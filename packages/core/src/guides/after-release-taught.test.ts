// ISS-1837: the door that records a criterion as judged after the release is named where an agent reads
// about unrun criteria, so it is found before a master judges one on staging and driver_idle repeats.
//
// @direct-test-of packages/core/src/guides/release-tags-guide.ts

import { AFTER_RELEASE_FIELD } from '@forge/contracts/record-events';
import { describe, expect, it } from 'vitest';
import { DISPATCH_GUIDE } from './dispatch-guide.js';
import { FORGE_MASTER_GUIDE } from './master-guide.js';
import { RELEASE_TAGS_GUIDE } from './release-tags-guide.js';

describe('the judged-after-release door is taught', () => {
  it.each([
    ['release-tags', RELEASE_TAGS_GUIDE],
    ['forge-master', FORGE_MASTER_GUIDE],
    ['dispatch', DISPATCH_GUIDE],
  ])('in the %s guide, with its refusal', (_slug, guide) => {
    expect(guide.body).toContain(AFTER_RELEASE_FIELD);
    expect(guide.body).toContain('EVENT_AFTER_RELEASE_INVALID');
  });
});
