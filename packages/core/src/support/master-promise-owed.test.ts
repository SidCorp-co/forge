import { beforeEach, describe, expect, it, vi } from 'vitest';

const THREADS = 600;
const rows = Array.from({ length: THREADS }, (_, i) => ({
  id: `p${i}`,
  roomId: 'room-1',
  rid: 'GENERAL',
  thread: `t${i}`,
  input: { what: 'x', dueAt: '2026-12-01T00:00:00Z' },
  charged: false,
}));
const calls = { roomById: 0, siblings: 0, slugs: 0, projectOfThread: 0 };

vi.mock('../db/client.js', () => ({
  db: {
    select: () => {
      const q: Record<string, unknown> = {};
      for (const k of ['from', 'innerJoin', 'where', 'orderBy']) q[k] = () => q;
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve(rows).then(ok);
      return q;
    },
  },
}));
vi.mock('./store.js', () => ({
  insertAction: vi.fn(),
  roomById: async () => {
    calls.roomById += 1;
    return { id: 'room-1', projectId: 'home', kind: 'operations', scope: 'forge' };
  },
}));
vi.mock('../projects/read.js', () => ({
  orgSiblingProjects: async () => {
    calls.siblings += 1;
    return [{ id: 'mine', slug: 'mine' }];
  },
}));
vi.mock('./thread.js', () => ({
  projectSlugsOfRecordedThreads: async () => {
    calls.slugs += 1;
    return new Map([
      ['t0', ['mine']],
      ['t1', ['other']],
    ]);
  },
}));
vi.mock('./technical-channel.js', () => ({
  projectOfThread: async (_room: unknown, thread: string) => {
    calls.projectOfThread += 1;
    for (let i = 0; i < 13; i += 1) await Promise.resolve();
    return thread === 't0' ? 'mine' : 'home';
  },
}));

describe('a master’s owed read of promises (window-15 memory leak; ISS-2288 c27)', () => {
  beforeEach(() => {
    for (const k of Object.keys(calls)) (calls as Record<string, number>)[k] = 0;
  });

  it('reads no room, binding or thread map: the voice a promise records charges it, in the one query', async () => {
    const { roomPromisesOwed } = await import('./master-promise.js');
    const owed = await roomPromisesOwed('mine');
    expect(owed).toHaveLength(THREADS);
    expect(calls).toEqual({ roomById: 0, siblings: 0, slugs: 0, projectOfThread: 0 });
  });
});
