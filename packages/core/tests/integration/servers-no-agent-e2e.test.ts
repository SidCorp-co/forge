// FB-1539: an order no infra agent could claim waited ten minutes in silence.
// ISS-2417: a service added where no agent runs its orders, and an order on it, were taken in silence.
// @direct-test-of packages/core/src/servers/commands.ts
// @direct-test-of packages/core/src/servers/rules.ts
// @direct-test-of packages/core/src/servers/read.ts
// @direct-test-of packages/core/src/servers/agent-heartbeat.ts
// @direct-test-of packages/core/src/servers/agent-reach.ts
// @direct-test-of packages/core/src/servers/command-reap.ts
// @direct-test-of packages/core/src/servers/service.ts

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
let otherProjectId: string;
let otherAgent: string;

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
  const otherAgentUser = await createTestUser({ kind: 'agent' });
  otherProjectId = (await createTestProject(ownerUser.id)).id;
  await addProjectMember(otherProjectId, otherAgentUser.id, 'member');
  otherAgent = await patToken(otherAgentUser.id, [otherProjectId]);
}, 120_000);

async function declareAged(server: string, services: [string, string][] = []) {
  await declare(projectId, server, 'host', 'prod');
  // a new machine is held for its first minutes, so services are added before it is aged
  for (const [service, project] of services) {
    const add = await api(owner, 'POST', `/api/projects/${projectId}/servers/${server}/services`, {
      name: service,
      projectId: project,
    });
    expect(add.status, JSON.stringify(add.body)).toBe(201);
  }
  await rows(sql`UPDATE servers SET created_at = now() - interval '2 days' WHERE name = ${server}`);
}

async function heldOf(server: string) {
  const read = await api(member, 'GET', `/api/projects/${projectId}/servers`);
  return list(read.body, 'servers').find((s) => s.name === server)?.agentHeld;
}

async function plantCommand(
  server: string,
  state: string,
  claimedAgo: string | null,
  decidedAgo = '0 minutes',
) {
  const [row] = await rows<{ id: string }>(
    sql`INSERT INTO server_commands (project_id, server_name, environment, action, params, state, mode, decided_at, claimed_at)
        VALUES (${projectId}, ${server}, 'prod', 'logs', ${JSON.stringify({ target: 'nginx' })}::jsonb, ${state}, 'approved', now() - ${decidedAgo}::interval,
                ${claimedAgo === null ? null : sql`now() - ${claimedAgo}::interval`})
        RETURNING id`,
  );
  if (!row) throw new Error('no planted command');
  return row.id;
}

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
    expect(said).toMatch(/no agent pass and no claimed command are recorded on it/);
    expect(said).toMatch(/responsible project test-/);
    const [written] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM server_commands WHERE server_name = ${srv} AND action = 'logs'`,
    );
    expect(written?.n).toBe(0);

    await rows(
      sql`UPDATE servers SET agent_seen_at = now() - interval '2 hours', holder_seen_at = now() - interval '2 hours' WHERE name = ${srv}`,
    );
    const stale = await order(member, srv, 'logs');
    expect(stale.body.code).toBe('SERVER_NO_INFRA_AGENT');
    expect(JSON.stringify(stale.body)).toMatch(/its agent was last seen at/);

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

  // ISS-2280: rke2-sidcorp belongs to forge, whose agent runs nowhere there; the agents of the
  // projects running services on it passed every few seconds and stamped nothing.
  it('takes the pass of a project that runs a service on the machine as its agent’s', async () => {
    const srv = name('shared-host');
    await declareAged(srv, [['theirs', otherProjectId]]);
    expect(await heldOf(srv)).toBe(false);
    const pass = await api(
      otherAgent,
      'GET',
      `/api/projects/${otherProjectId}/servers/commands?state=approved&limit=100`,
    );
    expect(pass.status, JSON.stringify(pass.body)).toBe(200);
    expect(await heldOf(srv)).toBe(true);
  });

  it('names the last claimed command when no pass is stamped', async () => {
    const srv = name('claimed-host');
    await declareAged(srv);
    await plantCommand(srv, 'succeeded', '3 days');
    const refused = await order(member, srv, 'logs');
    expect(refused.body.code).toBe('SERVER_NO_INFRA_AGENT');
    const said = JSON.stringify(refused.body);
    expect(said).toMatch(
      /no agent pass is recorded on it; the last command an agent claimed on it was a logs at .*, now succeeded/,
    );
    expect(said).not.toMatch(/ever passed/);
  });

  it('takes a claim and a report of a command on the machine as its agent holding it', async () => {
    const srv = name('claiming-host');
    await declareAged(srv);
    expect(await heldOf(srv)).toBe(false);
    const waiting = await plantCommand(srv, 'approved', null);
    const claim = await api(
      agent,
      'POST',
      `/api/projects/${projectId}/servers/commands/${waiting}/claim`,
    );
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    expect(await heldOf(srv)).toBe(true);
    await rows(
      sql`UPDATE servers SET agent_seen_at = now() - interval '2 hours', holder_seen_at = now() - interval '2 hours' WHERE name = ${srv}`,
    );
    const report = await api(
      agent,
      'POST',
      `/api/projects/${projectId}/servers/commands/${waiting}/report`,
      { signature: claim.body.signature, ok: true, before: null, after: null, result: 'ok' },
    );
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    expect(await heldOf(srv)).toBe(true);
    const taken = await order(member, srv, 'logs');
    expect(taken.status, JSON.stringify(taken.body)).toBe(201);
  });
});

describe('a machine no live agent holds takes no service and no order, and a queued order is failed by name (ISS-2417)', () => {
  const installs = (said: string) => {
    expect(said).toContain('packages/infra-agent/README.md');
    expect(said).toContain('forge-infra-agent@');
  };

  it('refuses adding a service, naming the machine and how to install an agent, and writes nothing', async () => {
    const srv = name('bare-host');
    await declareAged(srv);
    const add = await api(owner, 'POST', `/api/projects/${projectId}/servers/${srv}/services`, {
      name: 'theirs',
      projectId: otherProjectId,
    });
    expect(add.status, JSON.stringify(add.body)).toBe(422);
    expect(add.body.code).toBe('SERVER_NO_INFRA_AGENT');
    const said = JSON.stringify(add.body);
    expect(said).toContain(srv);
    installs(said);
    const [kept] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM server_services ss JOIN servers s ON s.id = ss.server_id WHERE s.name = ${srv} AND ss.name = 'theirs'`,
    );
    expect(kept?.n).toBe(0);
  });

  it("refuses an order whose service neither its own project's agent nor the machine's runs, though another agent passes there", async () => {
    const srv = name('tenants-host');
    const ownerUser = await createTestUser({ verified: true });
    const third = (await createTestProject(ownerUser.id)).id;
    const thirdOwner = await userToken(ownerUser.id);
    await declareAged(srv, [
      ['theirs', otherProjectId],
      ['third', third],
    ]);
    await api(otherAgent, 'GET', `/api/projects/${otherProjectId}/servers/commands?state=approved`);
    expect(await heldOf(srv)).toBe(true);
    const thirdOrder = () =>
      api(thirdOwner, 'POST', `/api/projects/${third}/servers/commands`, {
        server: srv,
        service: 'third',
        action: 'logs',
        params: { target: 'nginx' },
      });
    const refused = await thirdOrder();
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(refused.body.code).toBe('SERVER_NO_INFRA_AGENT');
    const said = JSON.stringify(refused.body);
    expect(said).toContain(srv);
    expect(said).toMatch(/runs the orders of every service on/);
    installs(said);

    await api(agent, 'GET', `/api/projects/${projectId}/servers/commands?state=approved`);
    const taken = await thirdOrder();
    expect(taken.status, JSON.stringify(taken.body)).toBe(201);
  });

  it('fails a queued order no agent can reach with that reason, on a read and on the minute timer', async () => {
    const srv = name('lost-host');
    await declareAged(srv);
    const read = await plantCommand(srv, 'approved', null, '3 minutes');
    await api(member, 'GET', `/api/projects/${projectId}/servers/commands`);
    const timed = await plantCommand(srv, 'approved', null, '3 minutes');
    const servers = await import('../../src/servers/index.js');
    expect('orderReapTimer' in servers, 'core runs no servers.order-reap timer').toBe(true);
    await (
      servers as unknown as { orderReapTimer: { run: () => Promise<void> } }
    ).orderReapTimer.run();
    for (const id of [read, timed]) {
      const [row] = await rows<{ state: string; result: string | null }>(
        sql`SELECT state, result FROM server_commands WHERE id = ${id}`,
      );
      expect(row?.state).toBe('failed');
      expect(row?.result ?? '').toContain('SERVER_NO_INFRA_AGENT');
      expect(row?.result ?? '').toContain(srv);
      installs(row?.result ?? '');
    }
  });
});
