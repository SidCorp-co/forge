// ISS-2207 c6: a project with hundreds of owed messages is read within a bound, and the read stops when its caller is gone.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = { owed: [] as Record<string, unknown>[], pushed: 0, askedCalls: 0 };
vi.mock('./support/index.js', () => ({
  OVERDUE_AFTER_MS: 2 * 3_600_000,
  STATUS_DUE_AFTER_MS: 600_000,
  roomMessagesOwed: async () => state.owed,
  askedOf: async () => {
    state.askedCalls += 1;
    return new Map();
  },
  recordStatusDue: async () => undefined,
  openAsksOutsideOwed: async () => [],
  pushedAt: (rid: string, thread: string) => `${rid}\u0000${thread}`,
  pushedContextsOf: async (_p: string, at: { rid: string; thread: string }[]) => {
    state.pushed += at.length;
    return new Map(
      at.map((a) => [`${a.rid}\u0000${a.thread}`, { posts: [], linked: [], decisions: [] }]),
    );
  },
}));

const { heardWithContext } = await import('./execution-ports-heard.js');
const { HEARD_LISTED_MAX } = await import('./masters/owed-room-asks.js');

const owed = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    rid: 'r',
    thread: `t${i}`,
    text: `q${i}`,
    sinceMs: (n - i) * 60_000,
    author: 'bob',
    messageId: `x${i}`,
    edit: false,
  }));

beforeEach(() => {
  state.pushed = 0;
  state.askedCalls = 0;
});

describe('heardWithContext', () => {
  it('gives thread context to the newest listed messages only, however many are owed', async () => {
    state.owed = owed(300);
    const out = await heardWithContext('p');
    expect(out).toHaveLength(300);
    expect(state.pushed).toBe(HEARD_LISTED_MAX);
    expect(out.filter((o) => o.heard?.pushed)).toHaveLength(HEARD_LISTED_MAX);
    expect(out.find((o) => o.id === 'm299')?.heard?.pushed).toBeDefined();
    expect(out.find((o) => o.id === 'm0')?.heard?.pushed).toBeUndefined();
  });
  it('does no work once the caller has gone', async () => {
    state.owed = owed(300);
    const gone = AbortSignal.abort();
    await expect(heardWithContext('p', gone)).rejects.toThrow();
    expect(state.pushed).toBe(0);
    expect(state.askedCalls).toBe(0);
  });
});
