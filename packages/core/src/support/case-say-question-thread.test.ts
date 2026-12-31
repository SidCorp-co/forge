/**
 * ISS-1844: a room agent's case_say names the `question-<id>-<round>` thread its own task text tells it
 * to use, as `ask_owner` already takes it. A thread no member wrote in and Forge opened no notice in
 * stays refused by name, a question thread this group was not handed as SUPPORT_QUESTION_UNKNOWN.
 *
 * @direct-test-of packages/core/src/support/case-act.ts
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const world = vi.hoisted(() => ({
  held: new Map<string, string>(),
  opened: [] as Record<string, unknown>[],
  said: [] as string[],
  recorded: [] as Record<string, unknown>[],
}));

vi.mock('../cases/index.js', () => ({
  listCases: async () => [],
  projectsOfCaseId: async () => null,
  readCase: async () => ({ ok: true, value: { state: 'open', waitingOn: null, participants: [] } }),
  sayInCase: async (_a: unknown, caseId: string) => {
    world.said.push(caseId);
    return { ok: true, value: { id: caseId } };
  },
  waitInCase: async () => ({ ok: true, value: {} }),
  openCase: async (_a: unknown, _p: string, req: Record<string, unknown>) => {
    world.opened.push(req);
    return { ok: true, value: { id: 'case-1' } };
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
vi.mock('./question-task.js', () => ({
  owedBy: async () => null,
  ownersCitedMessage: async () => ({ ok: false, refusals: [] }),
  questionUnknown: (thread: string) => ({
    ok: false,
    refusals: [{ code: 'SUPPORT_QUESTION_UNKNOWN', path: '/thread', detail: thread }],
  }),
}));
vi.mock('./store.js', () => ({
  insertAction: async (row: Record<string, unknown>) => {
    world.recorded.push(row);
  },
}));
vi.mock('./thread.js', () => ({
  actingThread: async (_r: unknown, t: string) => world.held.get(t) ?? null,
}));

import { caseAct } from './case-act.js';

const room = { id: 'r1', projectId: 'home', principalUserId: 'u1', kind: 'support' } as RoomRow;
const QUESTION = 'question-4ff1c8d1-1';

beforeEach(() => {
  world.held = new Map([[QUESTION, 'conv-q']]);
  world.opened = [];
  world.said = [];
  world.recorded = [];
});

const codes = (out: Awaited<ReturnType<typeof caseAct>>) =>
  out.ok ? [] : out.refusals.map((r) => r.code);

describe('case_say on the question thread the question names (ISS-1844)', () => {
  it('opens a case from the question thread and records the hand-on there', async () => {
    const out = await caseAct(room, {
      action: 'case_say',
      title: 'owner case',
      body: 'b',
      thread: QUESTION,
    });
    expect(out.ok).toBe(true);
    expect(world.opened).toHaveLength(1);
    expect(world.recorded[0]).toMatchObject({
      conversationId: 'conv-q',
      thread: QUESTION,
      tool: 'case_say',
    });
  });

  it('says in an existing case naming the question thread', async () => {
    const out = await caseAct(room, {
      action: 'case_say',
      case: 'c1',
      body: 'b',
      thread: QUESTION,
    });
    expect(out.ok).toBe(true);
    expect(world.said).toEqual(['c1']);
  });

  it('refuses a question thread this group was not handed by name', async () => {
    const out = await caseAct(room, {
      action: 'case_say',
      title: 't',
      body: 'b',
      thread: 'question-other-1',
    });
    expect(codes(out)).toEqual(['SUPPORT_QUESTION_UNKNOWN']);
    expect(world.opened).toHaveLength(0);
  });

  it('still refuses a thread no member wrote in, SUPPORT_THREAD_UNKNOWN', async () => {
    const out = await caseAct(room, {
      action: 'case_say',
      case: 'c1',
      body: 'b',
      thread: 'nobody',
    });
    expect(codes(out)).toEqual(['SUPPORT_THREAD_UNKNOWN']);
    expect(world.said).toHaveLength(0);
  });
});
