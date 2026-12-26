// @direct-test-of packages/core/src/conversations/window-owed.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ failed: 0, opened: [] as unknown[] }));
vi.mock('../db/client.js', () => ({
  db: { select: () => ({ from: () => ({ where: async () => [{ n: h.failed }] }) }) },
}));
vi.mock('./windows.js', () => ({
  openOrExtendWindow: async (args: unknown) => {
    h.opened.push(args);
    return args;
  },
}));

const { OWED_TRIES, oweWindowAgain } = await import('./window-owed.js');
const window = {
  id: 'w-1',
  conversationId: 'c-1',
  projectId: 'p-1',
  adapter: 'rocketchat',
  firstSeq: 3,
  lastSeq: 5,
  origin: 'inbound',
} as const;

beforeEach(() => {
  h.failed = 1;
  h.opened = [];
});

describe('ISS-2111 c16: a failed turn leaves the person’s messages owed, bounded', () => {
  it('opens one more window over the same messages after the first failed turn', async () => {
    expect(await oweWindowAgain(window)).toBe(true);
    expect(h.opened).toEqual([
      {
        conversationId: 'c-1',
        projectId: 'p-1',
        adapter: 'rocketchat',
        seq: 3,
        lastSeq: 5,
        origin: 'inbound',
      },
    ]);
  });

  it('stops once its tries are spent, and opens nothing', async () => {
    h.failed = OWED_TRIES;
    expect(await oweWindowAgain(window)).toBe(false);
    expect(h.opened).toEqual([]);
  });

  it('owes nothing for a window nobody wrote into', async () => {
    expect(await oweWindowAgain({ ...window, origin: 'heartbeat' })).toBe(false);
    expect(h.opened).toEqual([]);
  });
});
