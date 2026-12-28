// The master verdict answers from a reading of the owed work kept 30 seconds per box and project
// (ISS-2207 c8, `owed-cache.ts`). An integration test changes its world and asks the verdict again
// within milliseconds, so under the keep it reads the world as it stood before the change, and with
// nothing kept a slow machine answers the pending line instead of the count. Under this setup file
// the verdict and the owed read compose the owed work afresh on every call, as
// `owed-compose.ts:readMasterWork` does; the keep itself is proven by its unit test
// (`owed-cache.test.ts`) and by `owed-read-kept-e2e`, which takes this mock off.

import { vi } from 'vitest';

vi.mock('../../src/masters/owed-cache.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/masters/owed-cache.js')>();
  return {
    ...real,
    // the composer is imported at the call: imported in the factory, its graph waits on this module
    readMasterWorkForVerdict: async (
      deviceId: string,
      projectId: string,
      lastDigest: string | null,
      whole: boolean,
    ) => {
      const { readMasterWork } = await import('../../src/masters/owed-compose.js');
      return readMasterWork(deviceId, projectId, lastDigest, whole);
    },
    readOwedKept: async (deviceId: string, projectId: string, signal?: AbortSignal) => {
      const { composeOwed } = await import('../../src/masters/owed-compose.js');
      const composedAt = new Date();
      return { composed: await composeOwed(deviceId, projectId, signal), composedAt };
    },
  };
});
