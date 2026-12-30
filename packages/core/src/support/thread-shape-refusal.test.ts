// @direct-test-of packages/contracts/src/support-channel.ts

import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { errorHandler } from '../middleware/error.js';
import { threadParam } from './master-thread-read.js';

const app = new Hono();
app.onError(errorHandler as never);
app.get('/:id/threads/:thread', threadParam, (c) => c.text('read'));
const PROJECT = '00000000-0000-4000-8000-000000000000';
const rowOf = async (thread: string) => {
  const res = await app.request(`/${PROJECT}/threads/${encodeURIComponent(thread)}`);
  return {
    status: res.status,
    row: ((await res.json()) as { error: { refusals: { detail: string }[] } }).error.refusals[0]
      ?.detail,
  };
};

// ISS-2285 c45 (judge B3A): a check notice with a wrong firing was refused with only "Invalid input"
describe('a thread id of neither shape is refused naming both', () => {
  it.each(['check:nightly-sweep:2026-12', 'check:not a firing', 'a thread?'])(
    '%s',
    async (thread) => {
      const { status, row } = await rowOf(thread);
      expect(status).toBe(400);
      expect(row).not.toBe('Invalid input');
      expect(row).toContain('the chat message id that opens it');
      expect(row).toContain(
        'check:<name>:<firing>, the firing <YYYY-MM-DD>, <YYYY-MM-DD>-<8 hex> or <12 hex>',
      );
    },
  );

  it('still takes both shapes', async () => {
    for (const thread of ['aBc_12-x', 'check:nightly-sweep:2026-12-30']) {
      expect((await app.request(`/${PROJECT}/threads/${encodeURIComponent(thread)}`)).status).toBe(
        200,
      );
    }
  });
});
