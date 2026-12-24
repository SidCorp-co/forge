// @direct-test-of packages/core/src/support/room-incident-note.ts
// ISS-2154: a pass brief lists recorded owner words only for the threads of the receiving project in a shared operations room.
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  threads: { A: 'p1', B: 'p2' } as Record<string, string>,
}));

const row = (id: string, thread: string) => ({
  id,
  roomId: 'room-1',
  projectId: 'p1',
  rid: 'rid',
  thread,
  signal: 'complaint',
  state: 'resumed',
  word: 'go on',
  quotes: [],
  stoppedAt: null,
  resumedAt: new Date('2026-12-24T06:00:00Z'),
  createdAt: new Date('2026-12-24T05:00:00Z'),
});

vi.mock('./room-incident-store.js', () => ({
  shownIncidents: async () => [row('i-a', 'A'), row('i-b', 'B'), row('i-c', 'C')],
}));
vi.mock('./room-incident-careful.js', () => ({ threadDecisionLines: async () => [] }));
vi.mock('./room-incident-watch.js', () => ({}));
vi.mock('./store.js', () => ({
  roomById: async () => ({ id: 'room-1', projectId: 'p1', kind: 'operations', scope: 'forge' }),
}));
vi.mock('./master-voice.js', () => ({
  masterVoiceOf: async () => ({ projects: ['p2'] }),
  mastersOfVoicedRoom: async () => ['p1', 'p2'],
}));
vi.mock('./technical-channel.js', () => ({
  projectOfThread: async (_room: unknown, thread: string) => state.threads[thread] ?? 'p1',
}));

const { incidentsOwedTo } = await import('./room-incident-note.js');

describe('recorded words in a shared operations room', () => {
  it('lists for a project only the threads that are its own', async () => {
    expect((await incidentsOwedTo('p2')).map((i) => i.thread)).toEqual(['B']);
  });

  it('gives the home project its own thread and the unrecorded ones, never another project’s', async () => {
    expect((await incidentsOwedTo('p1')).map((i) => i.thread)).toEqual(['A', 'C']);
  });
});
