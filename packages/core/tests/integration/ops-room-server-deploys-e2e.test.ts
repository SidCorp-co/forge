// ISS-2095 c3 against real Postgres: an operations room asked about a project that deploys through a
// server agent (epod on .10) reads its services' deploy state, never "no active deploy binding"; a deploy
// through it stays refused by name (`support/system-read-deploys.test.ts`).
// @direct-test-of packages/core/src/servers/deploy-state.ts
// @direct-test-of packages/core/src/support/system-read.ts
// @direct-test-of packages/core/src/support-ports.ts

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { serverCommands } from '../../src/db/schema-servers.js';
import { provideSupportPorts } from '../../src/support-ports.js';
import { api, userToken } from '../helpers/api.js';
import { createTestProject, createTestUser } from '../helpers/factories.js';

const { deploysPart } = await import('../../src/support/system-read.js');
type Room = Parameters<typeof deploysPart>[0];
type Scoped = Parameters<typeof deploysPart>[1];

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const machine = `prod-epod-${tag}`;
let epod: Scoped;
let neighbour: Scoped;
let bare: Scoped;
const ops = { id: randomUUID(), kind: 'operations', projectId: randomUUID() } as Room;

const scoped = (p: { id: string; slug: string }): Scoped => ({
  id: p.id,
  slug: p.slug,
  name: p.slug,
  issuePrefix: null,
});

beforeAll(async () => {
  provideSupportPorts();
  const owner = await createTestUser({ verified: true });
  const token = await userToken(owner.id);
  const e = await createTestProject(owner.id);
  const n = await createTestProject(owner.id);
  epod = scoped(e);
  neighbour = scoped(n);
  bare = scoped(await createTestProject(owner.id));
  const made = await api(token, 'POST', `/api/projects/${e.id}/servers`, {
    name: machine,
    approverIds: [owner.id],
    role: 'api',
    kind: 'coolify',
    environment: 'prod',
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const other = await api(token, 'POST', `/api/projects/${e.id}/servers/${machine}/services`, {
    name: `shop-${tag}`,
    projectId: n.id,
  });
  expect(other.status, JSON.stringify(other.body)).toBe(201);
  const row = (action: 'deploy' | 'status', at: string, result: string) => ({
    projectId: e.id,
    serverName: machine,
    serviceName: machine,
    environment: 'prod' as const,
    action,
    state: 'succeeded' as const,
    mode: action === 'status' ? ('immediate' as const) : ('approved' as const),
    result,
    createdAt: new Date(at),
    finishedAt: new Date(at),
  });
  await db
    .insert(serverCommands)
    .values([
      row('deploy', '2026-12-20T10:00:00Z', 'deployed v1.4.0'),
      row('deploy', '2026-12-27T10:00:00Z', 'deployed v1.4.1'),
      row('status', '2026-12-28T09:00:00Z', 'running:healthy'),
    ]);
}, 120_000);

describe('the ops room reads a project deploying through a server agent (ISS-2095 c3)', () => {
  it("answers epod's deploy state from its own services' history, never 'no active deploy binding'", async () => {
    const out = await deploysPart(ops, epod);
    expect(out, JSON.stringify(out)).toEqual([
      expect.objectContaining({
        via: 'server',
        server: machine,
        service: machine,
        environment: 'prod',
        lastDeploy: expect.objectContaining({ action: 'deploy', result: 'deployed v1.4.1' }),
        lastStatus: expect.objectContaining({ action: 'status', result: 'running:healthy' }),
      }),
    ]);
  });

  it("names no other project's service on the same machine", async () => {
    const out = (await deploysPart(ops, epod)) as { service: string }[];
    expect(out.map((s) => s.service)).not.toContain(`shop-${tag}`);
    const theirs = (await deploysPart(ops, neighbour)) as { service: string; lastDeploy: unknown }[];
    expect(theirs).toEqual([
      expect.objectContaining({ service: `shop-${tag}`, lastDeploy: null }),
    ]);
  });

  it('says a project with neither a binding nor a service has no deploy route', async () => {
    expect(await deploysPart(ops, bare)).toEqual({
      unread: expect.stringContaining('no service on a machine a server agent runs'),
    });
  });

});
