import type { NeedsYouDecision } from '@forge/contracts/needs-you-decisions';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// @direct-test-of packages/core/src/support/wait-reminder-waits.ts
// ISS-2304: one holder's Needs you read after another, three holders waited three whole reads end to end.

const reads = vi.hoisted(() => ({ inFlight: 0, most: 0 }));

vi.mock('../assistant/index.js', async (actual) => ({
  ...(await actual<object>()),
  readNeedsYouDecisions: async (_projectId: string, userId: string) => {
    reads.inFlight += 1;
    reads.most = Math.max(reads.most, reads.inFlight);
    await new Promise((r) => setTimeout(r, 20));
    reads.inFlight -= 1;
    const shared = {
      id: 'release:1.2.0',
      key: '1.2.0',
      entity: 'release',
      title: 'Ship 1.2.0?',
      answers: [],
      recommended: null,
      touchedAt: '2026-12-27T00:00:00.000Z',
      opens: { kind: 'release', key: '1.2.0' },
    };
    return [
      shared,
      { ...shared, id: `own:${userId}`, key: `own-${userId}` },
    ] as unknown as NeedsYouDecision[];
  },
}));
vi.mock('../permissions/index.js', async (actual) => ({
  ...(await actual<object>()),
  namedHolders: async (permission: string) =>
    permission === 'project.write'
      ? [
          { kind: 'human', id: 'u1', name: 'One' },
          { kind: 'human', id: 'u2', name: 'Two' },
          { kind: 'agent', id: 'a1', name: 'Agent' },
        ]
      : [{ kind: 'human', id: 'u3', name: 'Three' }],
}));
vi.mock('../lib/authz.js', async (actual) => ({
  ...(await actual<object>()),
  effectiveProjectRoles: async () => new Map(),
}));
vi.mock('../cases/index.js', async (actual) => ({
  ...(await actual<object>()),
  casesWaitingOnOwner: async () => [],
}));

const { projectWaits } = await import('./wait-reminder-waits.js');

beforeEach(() => {
  reads.inFlight = 0;
  reads.most = 0;
});

describe('the waits of a project with several holders', () => {
  it("reads every holder's Needs you side by side, not one after another", async () => {
    const waits = await projectWaits('p1', 'shop', null, new Date('2026-12-28T00:00:00Z'));
    expect(reads.most, 'the holders were read one after another').toBe(3);
    expect(waits.find((w) => w.id === 'release:1.2.0')?.owes.map((o) => o.userId)).toEqual([
      'u1',
      'u2',
      'u3',
    ]);
    expect(waits.map((w) => w.id)).toEqual(['release:1.2.0', 'own:u1', 'own:u2', 'own:u3']);
  });
});
