/**
 * ISS-1817: a room agent's case ask about pending work waits on the master by default, so core counts it
 * as owed (`cases/owed.ts:casesOwedMaster`) and places the master. The 12-13 shape is an ask with no
 * `waitOn` and no `followUpAt`, which woke nothing for 30 hours.
 *
 * @direct-test-of packages/core/src/support/case-act.ts
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const world = vi.hoisted(() => ({ opened: [] as Record<string, unknown>[] }));

vi.mock('../cases/index.js', () => ({
  listCases: async () => [],
  projectsOfCaseId: async () => null,
  readCase: async () => ({ ok: true, value: {} }),
  sayInCase: async () => ({ ok: true, value: {} }),
  waitInCase: async () => ({ ok: true, value: {} }),
  openCase: async (_a: unknown, _p: string, req: Record<string, unknown>) => {
    world.opened.push(req);
    return { ok: true, value: {} };
  },
}));
vi.mock('./ops-scope.js', () => ({
  namedProject: async () => ({ ok: true, value: { id: 'home', slug: 'home' } }),
  readableProject: async () => ({ ok: true, value: { id: 'home', slug: 'home' } }),
  peerProjectsOf: async () => [],
  peerReadRoomRefusal: () => null,
}));
vi.mock('./case-threads.js', () => ({
  linkedThreadsOf: async () => [],
  originIn: async () => undefined,
}));
vi.mock('./reference-acts.js', () => ({
  asRoomAgent: async (_r: unknown, _p: unknown, run: () => unknown) => run(),
}));
vi.mock('./ops-writes.js', () => ({ refusalsOf: async (run: () => unknown) => run() }));
vi.mock('./outcome.js', () => ({
  threadUnknown: () => ({ ok: false, refusals: [] }),
  no: () => ({ ok: false, refusals: [] }),
}));
vi.mock('./question-task.js', () => ({
  owedBy: async () => null,
  ownersCitedMessage: async () => ({ ok: false, refusals: [] }),
  questionUnknown: () => ({ ok: false, refusals: [] }),
}));
vi.mock('./thread.js', () => ({ actingThread: async () => 'conv-1' }));
vi.mock('./store.js', () => ({ insertAction: async () => undefined }));

import { caseAct } from './case-act.js';

const room = { id: 'r1', projectId: 'home', principalUserId: 'u1', kind: 'support' } as RoomRow;
const ask = {
  action: 'case_say',
  title: 'V3 and V4',
  body: 'when are they cut?',
  thread: 't1',
} as const;

beforeEach(() => {
  world.opened = [];
});

describe('a room agent case ask waits on the master by default (ISS-1817)', () => {
  it('waits on the master when it names neither waitOn nor followUpAt', async () => {
    await caseAct(room, ask);
    expect(world.opened[0]?.waitOn).toEqual({ role: 'master' });
  });

  it('keeps a wait the agent named on the owner', async () => {
    await caseAct(room, { ...ask, waitOn: { role: 'owner' } });
    expect(world.opened[0]?.waitOn).toEqual({ role: 'owner' });
  });

  it('keeps a follow-up the agent set, with no wait added beside it', async () => {
    const at = new Date(Date.now() + 3600_000).toISOString();
    await caseAct(room, { ...ask, followUpAt: at });
    expect(world.opened[0]?.waitOn).toBeUndefined();
    expect(world.opened[0]?.followUpAt).toBe(at);
  });
});
