/**
 * ISS-1786: a room agent reads an ecosystem peer's case and issue, read only. A room outsiders read is
 * refused by name, a project outside the organization and the ecosystem is refused by name, and a
 * write to a peer's case stays refused.
 *
 * @direct-test-of packages/core/src/support/ops-scope.ts
 * @direct-test-of packages/core/src/support/case-act.ts
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomRow } from './store.js';

const world = vi.hoisted(() => ({
  readers: 'team' as 'team' | 'users',
  siblings: [{ id: 'home', slug: 'adminhub-api', name: 'AdminHub API', issuePrefix: 'AH' }],
  peers: [] as { id: string; slug: string; name: string; issuePrefix: string | null }[],
  caseReaches: null as string[] | null,
  readCaseActors: [] as unknown[],
  said: 0,
}));

vi.mock('../projects/index.js', () => ({ orgSiblingProjects: async () => world.siblings }));
vi.mock('../ecosystem/index.js', () => ({ visiblePeerProjects: async () => world.peers }));
vi.mock('./grants.js', () => ({ readersOf: async () => world.readers }));
vi.mock('../integrations/index.js', () => ({ findBindingWithConnectionById: async () => null }));
vi.mock('../cases/index.js', () => ({
  listCases: async (id: string) => [{ id: `list-of-${id}` }],
  projectsOfCaseId: async () => world.caseReaches,
  readCase: async (actor: { peerReadFor?: string[] }, id: string) => {
    world.readCaseActors.push(actor);
    // the case's own seat reads it; a peer reads it only through `peerReadFor`
    const reaches = world.caseReaches ?? [];
    const own = reaches.includes('home');
    const peer = actor.peerReadFor?.some((p) => reaches.includes(p));
    return own || peer
      ? { ok: true, value: { id, log: [] } }
      : { ok: false, refusals: [{ code: 'CASE_NOT_FOUND', path: '/case', detail: id }] };
  },
  sayInCase: async () => {
    world.said += 1;
    return { ok: true, value: {} };
  },
  openCase: async () => ({ ok: true, value: {} }),
  waitInCase: async () => ({ ok: true, value: {} }),
}));
vi.mock('./case-threads.js', () => ({ linkedThreadsOf: async () => [] }));
vi.mock('./question-task.js', () => ({
  owedBy: async () => null,
  ownersCitedMessage: async () => ({ ok: false, refusals: [] }),
  questionUnknown: () => ({ ok: false, refusals: [] }),
}));
vi.mock('./thread.js', () => ({ actingThread: async () => null }));
vi.mock('./reference-acts.js', () => ({
  asRoomAgent: async (_r: unknown, _p: unknown, run: () => unknown) => run(),
}));
vi.mock('./ops-writes.js', () => ({
  refusalsOf: async (run: () => unknown) => run(),
}));
vi.mock('./store.js', () => ({ insertAction: async () => undefined }));

import { caseAct } from './case-act.js';
import { peerProjectsOf, readableProject } from './ops-scope.js';

const room = { id: 'r1', projectId: 'home', principalUserId: 'u1', kind: 'support' } as RoomRow;
const sso = { id: 'sso', slug: 'sid-sso', name: 'SSO', issuePrefix: 'SSO' };
const catalog = { id: 'cat', slug: 'catalog-api', name: 'Catalog', issuePrefix: 'CAT' };

beforeEach(() => {
  world.readers = 'team';
  world.peers = [sso, catalog];
  world.caseReaches = null;
  world.readCaseActors = [];
  world.said = 0;
});

describe('a room reads a peer project of its ecosystem (ISS-1786)', () => {
  it('names the peer a read project, flagged peer, in a team-only room', async () => {
    const out = await readableProject(room, 'catalog-api');
    expect(out).toMatchObject({ ok: true, value: { slug: 'catalog-api', peer: true } });
  });

  it('keeps an organization project a non-peer read', async () => {
    const out = await readableProject(room, 'adminhub-api');
    expect(out).toMatchObject({ ok: true, value: { slug: 'adminhub-api', peer: false } });
  });

  it('refuses a peer by name in a room outsiders read', async () => {
    world.readers = 'users';
    const out = await readableProject(room, 'sid-sso');
    expect(out).toMatchObject({
      ok: false,
      refusals: [{ code: 'SUPPORT_PEER_READ_ROOM_HAS_OUTSIDERS' }],
    });
  });

  it('refuses a project of neither the organization nor the ecosystem by name', async () => {
    const out = await readableProject(room, 'stranger-app');
    expect(out).toMatchObject({ ok: false, refusals: [{ code: 'OPS_OUT_OF_SCOPE' }] });
    expect(JSON.stringify(out)).toContain('stranger-app');
  });

  it('lists no peer an organization sibling already is', async () => {
    world.siblings = [...world.siblings, { ...sso }];
    expect((await peerProjectsOf(room)).map((p) => p.slug)).toEqual(['catalog-api']);
    world.siblings = world.siblings.slice(0, 1);
  });
});

describe("a room reads a peer's case and never writes in it (ISS-1786)", () => {
  it("reads sid-sso's case by id through the peer read in a team-only room", async () => {
    world.caseReaches = ['sso'];
    const out = await caseAct(room, { action: 'case_read', case: 'c-sso' });
    expect(out).toMatchObject({ ok: true, value: { id: 'c-sso' } });
    expect(world.readCaseActors.at(-1)).toMatchObject({ peerReadFor: ['sso'] });
  });

  it("lists a peer's cases where the read names the peer project", async () => {
    const out = await caseAct(room, { action: 'case_read', project: 'sid-sso' });
    expect(out).toMatchObject({ ok: true, value: { cases: [{ id: 'list-of-sso' }] } });
  });

  it("refuses a peer's case by name in a room outsiders read", async () => {
    world.readers = 'users';
    world.caseReaches = ['sso'];
    const out = await caseAct(room, { action: 'case_read', case: 'c-sso' });
    expect(out).toMatchObject({
      ok: false,
      refusals: [{ code: 'SUPPORT_PEER_READ_ROOM_HAS_OUTSIDERS' }],
    });
  });

  it('reads a case of no peer as absent', async () => {
    world.caseReaches = ['elsewhere'];
    const out = await caseAct(room, { action: 'case_read', case: 'c-x' });
    expect(out).toMatchObject({ ok: false, refusals: [{ code: 'CASE_NOT_FOUND' }] });
  });

  it('refuses a case_read naming a project outside the ecosystem by name', async () => {
    const out = await caseAct(room, { action: 'case_read', project: 'stranger-app' });
    expect(out).toMatchObject({ ok: false, refusals: [{ code: 'OPS_OUT_OF_SCOPE' }] });
  });

  it('refuses a case_say naming a peer project, since only a read reaches one', async () => {
    const out = await caseAct(room, {
      action: 'case_say',
      project: 'sid-sso',
      case: 'c-sso',
      body: 'hello',
    });
    expect(out).toMatchObject({ ok: false, refusals: [{ code: 'OPS_OUT_OF_SCOPE' }] });
    expect(world.said).toBe(0);
  });
});
