/**
 * FB-1539 (sidcorpserver04): an order no infra agent could claim waited ten minutes in silence.
 *
 * @direct-test-of packages/core/src/servers/commands.ts
 * @direct-test-of packages/core/src/servers/rules.ts
 * @direct-test-of packages/core/src/servers/read.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, type Body, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;
const list = (body: Body, key: string) => body[key] as Record<string, unknown>[];

let projectId: string;
let owner: string;
let ownerUserId: string;
let member: string;
let agent: string;

async function declare(project: string, server: string, kind: string, environment: string) {
  const res = await api(owner, 'POST', `/api/projects/${project}/servers`, {
    name: server,
    approverIds: [ownerUserId],
    role: 'api',
    kind,
    environment,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

const order = (token: string, server: string, action: string) =>
  api(token, 'POST', `/api/projects/${projectId}/servers/commands`, {
    server,
    action,
    params: { target: 'nginx' },
  });

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  const agentUser = await createTestUser({ kind: 'agent' });
  projectId = (await createTestProject(ownerUser.id)).id;
  await addProjectMember(projectId, memberUser.id, 'member');
  await addProjectMember(projectId, agentUser.id, 'member');
  owner = await userToken(ownerUser.id);
  ownerUserId = ownerUser.id;
  member = await userToken(memberUser.id);
  agent = await patToken(agentUser.id, [projectId]);
}, 120_000);

describe('an order on a machine no infra agent holds is refused at once (FB-1539)', () => {
  it('refuses it naming the machine and its project, writes nothing, and takes it once an agent passes', async () => {
    const srv = name('srv04-host');
    await declare(projectId, srv, 'host', 'prod');
    await rows(sql`UPDATE servers SET created_at = now() - interval '2 days' WHERE name = ${srv}`);
    const machine = async () => {
      const read = await api(member, 'GET', `/api/projects/${projectId}/servers`);
      return list(read.body, 'servers').find((s) => s.name === srv);
    };
    expect(await machine()).toMatchObject({ agentSeenAt: null, agentHeld: false });

    const refused = await order(member, srv, 'logs');
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(refused.body.code).toBe('SERVER_NO_INFRA_AGENT');
    const said = JSON.stringify(refused.body);
    expect(said).toContain(srv);
    expect(said).toMatch(/no agent has ever passed/);
    expect(said).toMatch(/responsible project test-/);
    const [written] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM server_commands WHERE server_name = ${srv} AND action = 'logs'`,
    );
    expect(written?.n).toBe(0);

    await rows(
      sql`UPDATE servers SET agent_seen_at = now() - interval '2 hours' WHERE name = ${srv}`,
    );
    const stale = await order(member, srv, 'logs');
    expect(stale.body.code).toBe('SERVER_NO_INFRA_AGENT');
    expect(JSON.stringify(stale.body)).toMatch(/last pass was at/);

    const pass = await api(
      agent,
      'GET',
      `/api/projects/${projectId}/servers/commands?state=approved&limit=100`,
    );
    expect(pass.status, JSON.stringify(pass.body)).toBe(200);
    expect(await machine()).toMatchObject({ agentHeld: true });
    const taken = await order(member, srv, 'logs');
    expect(taken.status, JSON.stringify(taken.body)).toBe(201);
    expect(taken.body.command).toMatchObject({ state: 'approved' });
  });
});
