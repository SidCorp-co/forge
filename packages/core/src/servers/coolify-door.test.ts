// The Coolify door passes a call only for the project's own applications (ISS-1847, REQ-126).

import { effectiveTierAllows } from '@forge/contracts/tiers';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  environment: 'dev' as 'dev' | 'stg' | 'prod',
  serviceEnvironment: null as 'stg' | 'prod' | null,
  calls: [] as string[],
  owner: 'other-project' as string | null,
  policy: { production: { write: 'approval' } } as Parameters<typeof effectiveTierAllows>[0],
}));

vi.mock('./service.js', () => ({
  resolveServer: async () => ({
    ok: true,
    server: { id: 's1', name: 'coolify-1', kind: 'coolify', environment: state.environment },
    service: { name: 'x', environment: state.serviceEnvironment },
  }),
}));
vi.mock('../project-config/index.js', async (original) => ({
  ...(await original<object>()),
  recordAgentAct: async () => undefined,
  readTierFacts: async () => ({
    environments: {},
    declared: {},
    allows: effectiveTierAllows(state.policy),
  }),
}));
vi.mock('../release-batch/index.js', () => ({
  activeCoolifyIntegrations: async () => [
    {
      id: 'b1',
      environment: null,
      config: { targets: [{ resourceUuid: 'own-app-1' }] },
      pair: {},
    },
  ],
}));
vi.mock('../integrations/index.js', () => ({ buildContextFromBinding: () => ({}) }));
vi.mock('../integrations/deploy/index.js', () => ({
  CoolifyApiError: class extends Error {},
  summarizeApplication: (a: { uuid: string }) => ({ uuid: a.uuid }),
  fetchCoolifyRuntimeLogs: async () => ({ logs: '' }),
  buildClient: () => ({
    listApplications: async () => [{ uuid: 'own-app-1' }, { uuid: 'theirs-app-9' }],
    getApplication: async (u: string) => {
      state.calls.push(`get ${u}`);
      return { uuid: u };
    },
    restartApplication: async (u: string) => {
      state.calls.push(`restart ${u}`);
      return { message: 'ok' };
    },
    deploy: async ({ resourceUuid }: { resourceUuid: string }) => {
      state.calls.push(`deploy ${resourceUuid}`);
      return {};
    },
  }),
}));
vi.mock('../db/client.js', () => {
  const chain: Record<string, unknown> = {};
  for (const k of ['select', 'from', 'innerJoin', 'where']) chain[k] = () => chain;
  chain.limit = async () => (state.owner ? [{ slug: state.owner }] : []);
  chain.insert = () => ({ values: async () => undefined });
  return { db: chain };
});

import { callCoolify, parseCall } from './coolify-door.js';

const actor = { id: 'u1', agency: 'agent' as const };
const call = (method: 'GET' | 'POST', path: string, query?: Record<string, string>) =>
  callCoolify('p1', 'coolify-1', actor, { method, path, ...(query ? { query } : {}) });

beforeEach(() => {
  state.policy = { production: { write: 'approval' } };
  state.environment = 'dev';
  state.serviceEnvironment = null;
  state.calls = [];
  state.owner = 'other-project';
});

describe('parseCall', () => {
  it('names only the passed routes and queries', () => {
    expect(
      parseCall({ method: 'GET', path: '/applications/abcd/logs', query: { lines: '5' } }),
    ).toMatchObject({ route: 'logs' });
    expect(
      parseCall({ method: 'POST', path: '/deploy', query: { uuid: 'a1b2,c3d4' } }),
    ).toMatchObject({ route: 'deploy', uuids: ['a1b2', 'c3d4'] });
    expect(parseCall({ method: 'POST', path: '/deploy', query: { tag: 'x' } })).toBeNull();
    expect(parseCall({ method: 'POST', path: '/applications/abcd/stop' })).toBeNull();
    expect(
      parseCall({ method: 'GET', path: '/applications/abcd/envs', query: { x: '1' } }),
    ).toBeNull();
    expect(parseCall({ method: 'GET', path: '/servers' })).toBeNull();
  });
});

describe('the door', () => {
  it("refuses another project's application by name and project, before any call", async () => {
    const out = await call('GET', '/applications/theirs-app-9/logs');
    expect(out).toMatchObject({ ok: false });
    const text = JSON.stringify(out);
    expect(text).toContain('SERVER_COOLIFY_APP_OF_OTHER_PROJECT');
    expect(text).toContain('theirs-app-9');
    expect(text).toContain('other-project');
    expect(state.calls).toEqual([]);
  });

  it('refuses a deploy that names one foreign uuid among its own', async () => {
    const out = await call('POST', '/deploy', { uuid: 'own-app-1,theirs-app-9' });
    expect(JSON.stringify(out)).toContain('SERVER_COOLIFY_APP_OF_OTHER_PROJECT');
    expect(state.calls).toEqual([]);
  });

  it('filters the application list to the project own', async () => {
    const out = await call('GET', '/applications');
    expect(out).toMatchObject({ ok: true, body: { applications: [{ uuid: 'own-app-1' }] } });
  });

  it('runs a restart on dev and passes none on prod', async () => {
    expect(await call('POST', '/applications/own-app-1/restart')).toMatchObject({ ok: true });
    expect(state.calls).toEqual(['restart own-app-1']);
    state.environment = 'prod';
    state.calls = [];
    const out = await call('POST', '/applications/own-app-1/restart');
    expect(JSON.stringify(out)).toContain('SERVER_COOLIFY_WRITE_NOT_PASSED');
    expect(state.calls).toEqual([]);
    state.policy = undefined;
    expect(await call('POST', '/applications/own-app-1/restart')).toMatchObject({ ok: true });
    expect(state.calls).toEqual(['restart own-app-1']);
  });

  it('passes neither a restart nor a deploy of a declared prod service on a staging machine', async () => {
    state.environment = 'stg';
    state.serviceEnvironment = 'prod';
    for (const out of [
      await call('POST', '/applications/own-app-1/restart'),
      await call('POST', '/deploy', { uuid: 'own-app-1' }),
    ]) {
      expect(JSON.stringify(out)).toContain('SERVER_COOLIFY_WRITE_NOT_PASSED');
    }
    expect(state.calls).toEqual([]);
  });

  it('runs a restart of a service of no declared environment on a staging machine', async () => {
    state.environment = 'stg';
    expect(await call('POST', '/applications/own-app-1/restart')).toMatchObject({ ok: true });
    expect(state.calls).toEqual(['restart own-app-1']);
  });
});
