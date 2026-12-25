/** @direct-test-of packages/core/src/devices/release-waits.ts */
import { describe, expect, it } from 'vitest';
import { refuseWhileReleaseWaits } from './release-waits.js';

const waiting = { jobId: 'job-release-A', projectId: 'proj-A' };
const steward = { id: 'job-steward-B', type: 'steward', projectId: 'proj-B' };

describe('refuseWhileReleaseWaits', () => {
  it("refuses another project's steward by name, naming the waiting release job", async () => {
    const err = await refuseWhileReleaseWaits(steward, 'dev-1', async () => waiting).then(
      () => null,
      (e: unknown) =>
        e as {
          code?: string;
          message?: string;
          refusals?: Array<{ code: string; detail: string }>;
        },
    );
    expect(err).not.toBeNull();
    const text = JSON.stringify(err, Object.getOwnPropertyNames(err));
    expect(text).toContain('RELEASE_WAITS_ON_THIS_BOX');
    expect(text).toContain('job-release-A');
  });

  it("still takes the release's own prepare", async () => {
    await expect(
      refuseWhileReleaseWaits(
        { id: 'job-release-A', type: 'release_batch', projectId: 'proj-A' },
        'dev-1',
        async () => waiting,
      ),
    ).resolves.toBeUndefined();
  });

  it('takes a steward where no release waits', async () => {
    await expect(
      refuseWhileReleaseWaits(steward, 'dev-1', async () => null),
    ).resolves.toBeUndefined();
  });
});
