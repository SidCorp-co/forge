// @direct-test-of packages/core/src/support/owner-settle.ts
// ISS-2193: a thread two projects record is both projects': a case of either settles from it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const world = vi.hoisted(() => ({
  recorded: ['alpha', 'beta'] as string[],
  caseProject: 'p-alpha',
}));

vi.mock('../db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [
            { projectId: world.caseProject, state: 'waiting', waitingOnRole: 'owner' },
          ],
        }),
      }),
    }),
  },
}));
vi.mock('../db/schema-cases.js', () => ({ cases: { id: 'id' } }));
vi.mock('../db/schema-support.js', () => ({ supportActions: { id: 'id' } }));
vi.mock('../lib/logger.js', () => ({ logger: { error: () => {} } }));
vi.mock('../projects/index.js', () => ({
  orgSiblingProjects: async () => [
    { id: 'p-alpha', slug: 'alpha' },
    { id: 'p-beta', slug: 'beta' },
  ],
}));
vi.mock('./dispatch.js', () => ({ deliverWaiting: async () => {} }));
vi.mock('./owner-answer.js', () => ({ answerAsk: async () => ({}), openAsksOf: async () => [] }));
vi.mock('./owner-ask.js', () => ({ ASK: 'ask' }));
vi.mock('./owner-ask-case.js', () => ({ ownerSaysInCase: async () => null }));
vi.mock('./owner-word-cited.js', () => ({
  ownerWordRefusal: async () => ({ ok: true, value: null }),
  recordOwnerWord: async () => {},
}));
vi.mock('./question-task.js', () => ({
  owedBy: async () => 'owner-key',
  ownersCitedMessage: async () => ({
    ok: true,
    value: { owner: 'owner-key', text: 'do it', byWait: false, thread: 'T' },
  }),
}));
vi.mock('./store.js', () => ({ roomById: async () => null }));
vi.mock('./thread.js', () => ({
  projectSlugsOfRecordedThreads: async () => new Map([['T', world.recorded]]),
}));

import { settleOwnerWait } from './owner-settle.js';

const room = { id: 'r1', rid: 'RID', projectId: 'p-alpha', kind: 'operations' } as RoomRow;

beforeEach(() => {
  world.recorded = ['alpha', 'beta'];
});

describe('settling what the owner owes from a thread two projects record (ISS-2193)', () => {
  it('settles a case of either project, whichever is listed last', async () => {
    for (const project of ['p-alpha', 'p-beta']) {
      world.caseProject = project;
      const out = await settleOwnerWait(room, { thread: 'T', case: 'c1', message: 'm1' });
      expect(out.ok, project).toBe(true);
    }
  });

  it('still refuses a case of a project the thread is not recorded for', async () => {
    world.caseProject = 'p-gamma';
    const out = await settleOwnerWait(room, { thread: 'T', case: 'c1', message: 'm1' });
    expect(out.ok).toBe(false);
    expect(JSON.stringify(out)).toContain('SUPPORT_ASK_OTHER_PROJECT');
  });
});
