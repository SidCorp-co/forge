// @direct-test-of packages/core/src/release-batch/head-already-tagged.ts
// @direct-test-of packages/core/src/release-batch/roster-correction.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rows = vi.fn();
vi.mock('../db/client.js', () => ({
  db: { select: () => ({ from: () => ({ where: () => rows() }) }) },
}));
const shipped = vi.fn();
vi.mock('./shipped-releases.js', () => ({
  shippedReleaseRuns: (...a: unknown[]) => shipped(...a),
}));
vi.mock('./release-tag-record.js', () => ({
  releaseTagOf: () => ({ state: 'tagged', name: 'v0.66.0', on: 'abc1234def' }),
}));
vi.mock('../project-config/index.js', () => ({
  readLandingBranches: async () => ({ promoted: null, defaultBranch: 'main' }),
}));
vi.mock('./sweep-head.js', () => ({
  productionHead: { read: async () => ({ sha: 'abc1234def', branch: 'main' }) },
}));
const recordShippedIn = vi.fn();
vi.mock('./shipped-in.js', () => ({ recordShippedIn: (...a: unknown[]) => recordShippedIn(...a) }));

import { refusalCodeOf } from '../lib/refusal.js';
import { assertHeadNotTagged } from './head-already-tagged.js';
import { reasonOf, refuseRelease } from './refuse.js';
import { correctRoster } from './roster-correction.js';

const cutAt = new Date('2026-12-01T00:00:00Z');
beforeEach(() => {
  rows.mockReset();
  recordShippedIn.mockReset();
  shipped.mockResolvedValue([{ version: '0.66.0', cutAt, commit: 'abc1234def', tagRecord: {} }]);
});

describe('a roster whose issues already shipped in the tagged release', () => {
  it('is refused RELEASE_HEAD_ALREADY_TAGGED naming the roster-corrections route when every issue landed before the cut', async () => {
    rows.mockResolvedValue([
      { id: 'a', at: new Date('2026-11-30T00:00:00Z') },
      { id: 'b', at: cutAt },
    ]);
    const err = await assertHeadNotTagged('p', ['a', 'b']).catch((e) => e);
    expect(refusalCodeOf(err)).toBe('RELEASE_HEAD_ALREADY_TAGGED');
    expect(reasonOf(err)).toContain('/releases/0.66.0/roster-corrections');
  });

  it('names the shipped-in-records route, not the correction, while one issue landed after the cut', async () => {
    rows.mockResolvedValue([
      { id: 'a', at: cutAt },
      { id: 'b', at: new Date('2026-12-02T00:00:00Z') },
    ]);
    const err = await assertHeadNotTagged('p', ['a', 'b']).catch((e) => e);
    expect(reasonOf(err)).toContain('shipped-in-records');
    expect(reasonOf(err)).toContain('version: "0.66.0"');
    expect(reasonOf(err)).not.toContain('roster-corrections');
  });

  // FB-1411: every issue marked after the cut was told to record it there, which is refused
  it('names the no-release record and the re-dated mark where every issue is marked after the cut', async () => {
    rows.mockResolvedValue([{ id: 'a', at: new Date('2026-12-02T00:00:00Z') }]);
    const err = await assertHeadNotTagged('p', ['a']).catch((e) => e);
    expect(reasonOf(err)).toContain('version: null');
    expect(reasonOf(err)).toContain('`landedAt`');
  });

  it('correctRoster settles each issue and names the one a record refuses, never silently', async () => {
    recordShippedIn
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(refuseRelease('RELEASE_REFUSED' as never, 'landed after the cut'));
    const r = await correctRoster({
      projectId: 'p',
      version: '0.66.0',
      userId: 'u',
      issueIds: ['a', 'b', 'a'],
      reason: 'roster incomplete',
      evidence: 'git merge-base --is-ancestor',
    });
    expect(r.settled).toEqual(['a']);
    expect(r.refused).toHaveLength(1);
    expect(r.refused[0]?.issueId).toBe('b');
    expect(recordShippedIn).toHaveBeenCalledTimes(2);
  });
});
