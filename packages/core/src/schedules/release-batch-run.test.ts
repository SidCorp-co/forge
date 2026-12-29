/**
 * @direct-test-of packages/core/src/schedules/release-batch-run.ts
 * @direct-test-of packages/core/src/release-batch/hold.ts
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const logged = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('../lib/logger.js', () => ({
  logger: { error: logged.error, info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

import { RefusalError } from '../lib/refusal.js';
import { refusalHold } from '../release-batch/hold.js';
import { provideSchedulesPorts } from './ports.js';
import { cutWaitingRelease } from './release-batch-run.js';

let thrown: unknown;
provideSchedulesPorts({
  createReleaseBatch: async () => {
    throw thrown;
  },
} as never);

const cut = () =>
  cutWaitingRelease({ projectId: 'p', userId: 'u', cutAs: 'automatic', issueIds: ['a'] });
const refusal = (code: string) =>
  new RefusalError([{ code, path: '', detail: `${code} detail` }], 'RELEASE_REFUSED');

beforeEach(() => logged.error.mockReset());

// A cut refused by name where production already holds its head is held by that code, owed by the
// agent that records where the work shipped, and never logged as a failed cut.
describe('an automatic cut refused because production already holds its head', () => {
  for (const code of ['RELEASE_HEAD_ALREADY_TAGGED', 'RELEASE_HEAD_ALREADY_SHIPPED']) {
    it(`is skipped under ${code}, held by it for the agent, with no error logged`, async () => {
      thrown = refusal(code);
      const outcome = await cut();
      expect(outcome.status).toBe('skipped');
      expect(outcome.code).toBe(code);
      expect(logged.error).not.toHaveBeenCalled();
      const hold = refusalHold(code, outcome.reasons ?? []);
      expect(hold.code).toBe(code);
      expect(hold.owes).toBe('agent');
    });
  }

  it('keeps a blocker held by its code, and an unnamed failure a failed cut', async () => {
    thrown = refusal('BATCH_IN_FLIGHT');
    expect((await cut()).code).toBe('BATCH_IN_FLIGHT');
    thrown = refusal('RELEASE_SOMETHING_UNEXPECTED');
    expect((await cut()).status).toBe('failed');
    thrown = new Error('db down');
    expect((await cut()).status).toBe('failed');
    expect(logged.error).toHaveBeenCalledTimes(2);
  });
});
