/**
 * A machine's figures (ISS-1847, REQ-126 BC-13), through the app against real Postgres and a
 * monitoring backend on loopback: the figures are asked of the monitoring connection the machine's
 * responsible project binds, by the machine's `forge_server` label; a series the server lacks reads
 * null; a project binding none reads null; an undeclared machine and another project's machine are
 * refused by name.
 *
 * @direct-test-of packages/core/src/servers/metrics.ts
 * @direct-test-of packages/core/src/monitoring/readings.ts
 * @direct-test-of packages/core/src/integrations/prometheus/client.ts
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { registerAllIntegrations } from '../../src/integration-registry.js';
import { api, userToken } from '../helpers/api.js';
import { createTestProject, createTestUser } from '../helpers/factories.js';
import {
  type Backend,
  bindInto,
  connect,
  startBackend,
  WIRED,
} from '../helpers/monitoring-world.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const machine = `hub-${tag}`;
const bare = `bare-${tag}`;

let backend: Backend;
let bound: string;
let unbound: string;
let stranger: string;
let boundToken: string;
let unboundToken: string;
let strangerToken: string;

const declare = (token: string, project: string, name: string) =>
  api(token, 'POST', `/api/projects/${project}/servers`, {
    name,
    role: 'api',
    kind: 'host',
    environment: 'prod',
  });
const metrics = (token: string, project: string, name: string) =>
  api(token, 'GET', `/api/projects/${project}/servers/${name}/metrics`);

beforeAll(async () => {
  registerAllIntegrations();
  backend = await startBackend();
  const a = await createTestUser({ verified: true });
  const b = await createTestUser({ verified: true });
  const c = await createTestUser({ verified: true });
  bound = (await createTestProject(a.id)).id;
  unbound = (await createTestProject(b.id)).id;
  stranger = (await createTestProject(c.id)).id;
  boundToken = await userToken(a.id);
  unboundToken = await userToken(b.id);
  strangerToken = await userToken(c.id);
  const made = await connect(boundToken, backend, 'none');
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const connectionId = (made.body.connection as { id: string }).id;
  backend.shape = WIRED([connectionId]);
  const bind = await bindInto(boundToken, connectionId, [{ projectId: bound, target: {} }]);
  expect(bind.status, JSON.stringify(bind.body)).toBe(200);
  expect((await declare(boundToken, bound, machine)).status).toBe(201);
  expect((await declare(unboundToken, unbound, bare)).status).toBe(201);
  expect((await declare(strangerToken, stranger, `other-${tag}`)).status).toBe(201);
}, 120_000);

afterAll(async () => {
  await backend?.close();
});

describe('a machine page reads its figures from the monitoring connection (BC-13)', () => {
  it('returns whole percentages by the forge_server label, null for a series the server lacks', async () => {
    const res = await metrics(boundToken, bound, machine);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.metrics).toEqual({ cpu: 12, memory: 64, disk: null });
    expect(backend.queries.length).toBe(3);
    expect(backend.queries.every((q) => q.includes(`forge_server="${machine}"`))).toBe(true);
  });

  it('is null, not zero, where the responsible project binds no monitoring', async () => {
    const res = await metrics(unboundToken, unbound, bare);
    expect(res.status).toBe(200);
    expect(res.body.metrics).toBeNull();
    expect(res.body.reason).toBe('not_connected');
    expect(res.body.owed).toContain('binds no monitoring connection');
  });

  it('says no_figures where the connection holds no series for the machine', async () => {
    backend.noSeries = true;
    try {
      const res = await metrics(boundToken, bound, machine);
      expect(res.body.reason).toBe('no_figures');
      expect(res.body.owed).toContain(`forge_server="${machine}"`);
      expect(res.body.owed).toContain('declares that label');
    } finally {
      backend.noSeries = false;
    }
    const ok = await metrics(boundToken, bound, machine);
    expect(ok.body.reason).toBeUndefined();
  });

  it('reports a refused credential as lost permission, never as a missing series (BC-11)', async () => {
    backend.refuseQuery = 403;
    try {
      const res = await metrics(boundToken, bound, machine);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.metrics).toMatchObject({ cpu: null, memory: null, disk: null });
      expect((res.body.metrics as { unreadable: { kind: string } }).unreadable.kind).toBe(
        'permission_lost',
      );
      backend.refuseQuery = 502;
      const down = await metrics(boundToken, bound, machine);
      expect((down.body.metrics as { unreadable: { kind: string } }).unreadable.kind).toBe(
        'failed',
      );
    } finally {
      backend.refuseQuery = null;
    }
    const back = await metrics(boundToken, bound, machine);
    expect((back.body.metrics as { unreadable?: unknown }).unreadable).toBeUndefined();
  });

  it('refuses an undeclared machine and another project machine by name', async () => {
    const none = await metrics(boundToken, bound, `ghost-${tag}`);
    expect(none.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(none.body)).toContain('SERVER_UNKNOWN');
    const theirs = await metrics(boundToken, bound, `other-${tag}`);
    expect(theirs.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(theirs.body)).toContain('SERVER_OF_OTHER_PROJECT');
  });
});
