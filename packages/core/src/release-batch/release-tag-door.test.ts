// @direct-test-of packages/core/src/release-batch/release-tag-door.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./refuse.js', async () => {
  const { refuser } = await import('../lib/refusal.js');
  return { refuseRelease: refuser('RELEASE_REFUSED') };
});
vi.mock('./version-rule.js', () => ({ highestClaimed: () => null }));
vi.mock('./gate.js', () => ({ resolveReleaseDeclaration: async () => ({ kind: 'external' }) }));
vi.mock('./version-store.js', () => ({
  givenVersionOrRefuse: (v: string) => v.replace(/^v/, ''),
  readLineageRuns: async () => [],
}));
vi.mock('../project-config/index.js', () => ({
  readLandingBranches: async () => ({ promoted: null, defaultBranch: 'main' }),
}));
const host = {
  fullName: 'o/r',
  host: 'github.com',
  branchContains: vi.fn(),
  tagCommit: vi.fn(),
};
vi.mock('../integrations/source-host/index.js', () => ({
  SourceHostUnavailable: class extends Error {},
  resolveSourceHost: async () => host,
}));

import { type RefusalError, refusalCodeOf } from '../lib/refusal.js';
import { makeReleaseTag } from './release-tag-door.js';

const reasonOf = (e: unknown) => (e as RefusalError).message;

const sha = 'a'.repeat(40);
const call = () => makeReleaseTag({ projectId: 'p', version: '1.2.0', commit: sha, userId: 'u' });

beforeEach(() => {
  host.branchContains.mockReset().mockResolvedValue(true);
  host.tagCommit.mockReset().mockResolvedValue({ kind: 'created', name: 'v1.2.0', sha });
});

describe('the release-tags door when the source host fails', () => {
  it('refuses RELEASE_TAG_HOST_FAILED, not a 500, when the landed-check throws', async () => {
    host.branchContains.mockRejectedValue(new Error('GitHub answered HTTP 502 for the compare'));
    const err = await call().catch((e) => e);
    expect(refusalCodeOf(err)).toBe('RELEASE_TAG_HOST_FAILED');
    expect(reasonOf(err)).toContain('HTTP 502');
    expect(reasonOf(err)).toContain('safe to repeat');
  });

  it('names what to do when the tag write throws', async () => {
    host.tagCommit.mockRejectedValue(new Error('HTTP 403'));
    const err = await call().catch((e) => e);
    expect(refusalCodeOf(err)).toBe('RELEASE_TAG_HOST_FAILED');
    expect(reasonOf(err)).toContain('source host binding');
  });

  it('makes the tag for a landed commit with no remote tag', async () => {
    expect(await call()).toMatchObject({ state: 'created', name: 'v1.2.0' });
  });
});
