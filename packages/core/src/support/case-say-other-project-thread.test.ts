/**
 * ISS-1981: in a shared operations room (`scope: forge`) a case_say naming a thread the binding records
 * as another project's is refused SUPPORT_THREAD_OF_ANOTHER_PROJECT, opening or linking; the project's
 * own thread, and any room that is not shared, stay accepted.
 *
 * @direct-test-of packages/core/src/support/case-act.ts
 * @direct-test-of packages/core/src/support/project-read.ts
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const world = vi.hoisted(() => ({
  recorded: new Map<string, string>(),
  alsoRecorded: new Map<string, string>(),
  opened: 0,
  said: 0,
}));

vi.mock('../cases/index.js', () => ({
  listCases: async () => [],
  projectsOfCaseId: async () => null,
  readCase: async () => ({ ok: true, value: { state: 'open', waitingOn: null, participants: [] } }),
  sayInCase: async (_a: unknown, caseId: string) => {
    world.said++;
    return { ok: true, value: { id: caseId } };
  },
  waitInCase: async () => ({ ok: true, value: {} }),
  openCase: async () => {
    world.opened++;
    return { ok: true, value: { id: 'case-1' } };
  },
}));
vi.mock('../projects/index.js', () => ({
  findProjectSlugs: async () => new Map([['home', 'sidcorp-mail']]),
}));
vi.mock('./ops-scope.js', () => ({
  namedProject: async () => ({ ok: true, value: { id: 'home', slug: 'sidcorp-mail' } }),
  readableProject: async () => ({ ok: true, value: { id: 'home', slug: 'sidcorp-mail' } }),
  peerProjectsOf: async () => [],
  peerReadRoomRefusal: () => null,
}));
vi.mock('../integrations/source-host/index.js', () => ({
  readSourceAccess: async () => ({ repository: null, bound: [], covering: [], admins: [] }),
  sourceDoorSaid: () => 'the door',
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
  questionUnknown: () => ({ ok: false, refusals: [] }),
}));
vi.mock('./store.js', () => ({ insertAction: async () => {} }));
vi.mock('./thread.js', () => ({
  actingThread: async () => 'conv',
  projectSlugsOfRecordedThreads: async () =>
    new Map(
      [...world.recorded].map(([thread, slug]) => [
        thread,
        [
          slug,
          ...(world.alsoRecorded.has(thread) ? [world.alsoRecorded.get(thread) as string] : []),
        ],
      ]),
    ),
  projectThreadOfRoom: async () => 'own-thread',
}));

import { caseAct } from './case-act.js';
import { readProjectFacts } from './project-read.js';

const shared = { id: 'r1', projectId: 'home', kind: 'operations', scope: 'forge' } as RoomRow;
const notShared = { ...shared, scope: 'project' } as RoomRow;

beforeEach(() => {
  world.recorded = new Map([
    ['orbit-thread', 'orbit'],
    ['own-thread', 'sidcorp-mail'],
  ]);
  world.alsoRecorded = new Map();
  world.opened = 0;
  world.said = 0;
});

const refusal = (out: Awaited<ReturnType<typeof caseAct>>) => (out.ok ? null : out.refusals[0]);

describe('case_say and another project’s thread of a shared room (ISS-1981)', () => {
  it('refuses opening a case in it, naming both projects and the thread to use', async () => {
    const out = await caseAct(shared, {
      action: 'case_say',
      title: 't',
      body: 'b',
      thread: 'orbit-thread',
    });
    expect(refusal(out)?.code).toBe('SUPPORT_THREAD_OF_ANOTHER_PROJECT');
    expect(refusal(out)?.detail).toMatch(/orbit.*sidcorp-mail.*own-thread/);
    expect(world.opened).toBe(0);
  });

  it('refuses linking it to an existing case', async () => {
    const out = await caseAct(shared, {
      action: 'case_say',
      case: 'c1',
      body: 'b',
      thread: 'orbit-thread',
    });
    expect(refusal(out)?.code).toBe('SUPPORT_THREAD_OF_ANOTHER_PROJECT');
    expect(world.said).toBe(0);
  });

  it('accepts a thread two projects record when the case is either one’s (ISS-2193)', async () => {
    world.recorded = new Map([['both-thread', 'sidcorp-mail']]);
    world.alsoRecorded = new Map([['both-thread', 'orbit']]);
    const out = await caseAct(shared, {
      action: 'case_say',
      title: 't',
      body: 'b',
      thread: 'both-thread',
    });
    expect(out.ok).toBe(true);
  });

  it('accepts the project’s own thread', async () => {
    const out = await caseAct(shared, {
      action: 'case_say',
      title: 't',
      body: 'b',
      thread: 'own-thread',
    });
    expect(out.ok).toBe(true);
    expect(world.opened).toBe(1);
  });

  it('accepts the same thread in a room that is not shared', async () => {
    const out = await caseAct(notShared, {
      action: 'case_say',
      title: 't',
      body: 'b',
      thread: 'orbit-thread',
    });
    expect(out.ok).toBe(true);
  });
});

describe('support.project in an operations room (ISS-1981)', () => {
  it('returns the project’s own recorded thread', async () => {
    const out = await readProjectFacts(shared);
    expect(out).toEqual({
      ok: true,
      value: {
        project: 'sidcorp-mail',
        thread: 'own-thread',
        source: {
          repository: null,
          binding: [],
          connectionsCovering: [],
          projectAdmins: [],
          toBind: 'the door',
        },
      },
    });
  });
});
