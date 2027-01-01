// ISS-2280: an agent was served another project's command and refused it about 4,300 times.
// ISS-2417: sidchat-stg's status order on sidcorpproxy-epod, held by epod's agent, stayed approved,
// because the pass listed only epod's own orders and sidchat runs no agent.
// @direct-test-of packages/core/src/servers/commands.ts
// @direct-test-of packages/core/src/servers/routes.ts
// @direct-test-of packages/core/src/servers/agent-heartbeat.ts
// @direct-test-of packages/core/src/servers/agent-reach.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const machine = `shared-${tag}`;
const tenantMachine = `tenant-own-${tag}`;
let responsible: string;
let tenant: string;
let owner: string;
let tenantOwner: string;
let agent: string;
let tenantAgent: string;
let ordered: string;
let elsewhere: string;

const list = async (token: string, project: string, query: string) => {
  const res = await api(token, 'GET', `/api/projects/${project}/servers/commands${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.commands as { id: string }[]).map((c) => c.id);
};

const pass = (token: string, project: string) => list(token, project, '?state=approved&limit=100');

async function declare(token: string, project: string, name: string, approver: string) {
  const res = await api(token, 'POST', `/api/projects/${project}/servers`, {
    name,
    approverIds: [approver],
    role: 'proxy',
    kind: 'docker',
    environment: 'prod',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

const statusOrder = (server: string, service: string, target: string) =>
  api(tenantOwner, 'POST', `/api/projects/${tenant}/servers/commands`, {
    server,
    service,
    action: 'status',
    params: { target },
  });

beforeAll(async () => {
  const a = await createTestUser({ verified: true });
  const t = await createTestUser({ verified: true });
  const bot = await createTestUser({ kind: 'agent' });
  const tenantBot = await createTestUser({ kind: 'agent' });
  responsible = (await createTestProject(a.id)).id;
  tenant = (await createTestProject(t.id)).id;
  for (const p of [responsible, tenant])
    await seedTierPolicy(p, { allows: { production: { write: 'approval' } } });
  await addProjectMember(responsible, bot.id, 'member');
  await addProjectMember(tenant, tenantBot.id, 'member');
  owner = await userToken(a.id);
  tenantOwner = await userToken(t.id);
  agent = await patToken(bot.id, [responsible]);
  tenantAgent = await patToken(tenantBot.id, [tenant]);
  await declare(owner, responsible, machine, a.id);
  await declare(tenantOwner, tenant, tenantMachine, t.id);
  const service = await api(
    owner,
    'POST',
    `/api/projects/${responsible}/servers/${machine}/services`,
    {
      name: 'tenant-stg',
      projectId: tenant,
    },
  );
  expect(service.status, JSON.stringify(service.body)).toBe(201);
  await rows(
    sql`UPDATE servers SET created_at = now() - interval '2 days' WHERE name IN (${machine}, ${tenantMachine})`,
  );
  await pass(agent, responsible);
  const res = await statusOrder(machine, 'tenant-stg', 'tenant-stg-app-1');
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect(res.body.command).toMatchObject({ state: 'approved' });
  ordered = (res.body.command as { id: string }).id;
  await rows(
    sql`UPDATE servers SET holder_seen_at = now(), agent_seen_at = now() WHERE name = ${tenantMachine}`,
  );
  const other = await statusOrder(tenantMachine, tenantMachine, 'app-1');
  expect(other.status, JSON.stringify(other.body)).toBe(201);
  elsewhere = (other.body.command as { id: string }).id;
}, 120_000);

describe("the agent holding a machine runs another project's order for a service on it (ISS-2417)", () => {
  it('serves it in the pass, takes the claim and the report, and the result lands on the tenant', async () => {
    expect(await pass(agent, responsible)).toContain(ordered);
    const claim = await api(
      agent,
      'POST',
      `/api/projects/${responsible}/servers/commands/${ordered}/claim`,
    );
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    expect(claim.body.command).toMatchObject({ id: ordered, projectId: tenant });
    const report = await api(
      agent,
      'POST',
      `/api/projects/${responsible}/servers/commands/${ordered}/report`,
      {
        signature: claim.body.signature,
        ok: true,
        before: null,
        after: null,
        result: 'Up 3 hours',
      },
    );
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    const read = await api(tenantOwner, 'GET', `/api/projects/${tenant}/servers/commands`);
    const row = (read.body.commands as { id: string; state: string; result: string }[]).find(
      (c) => c.id === ordered,
    );
    expect(row).toMatchObject({ state: 'succeeded', result: 'Up 3 hours' });
  });

  it("never serves the tenant's order on a machine the agent's project is not responsible for", async () => {
    expect(await pass(agent, responsible)).not.toContain(elsewhere);
    const claim = await api(
      agent,
      'POST',
      `/api/projects/${responsible}/servers/commands/${elsewhere}/claim`,
    );
    expect(claim.body.code).toBe('SERVER_COMMAND_UNKNOWN');
  });

  it("leaves the order to the tenant's own agent while that agent passes", async () => {
    const again = await statusOrder(machine, 'tenant-stg', 'tenant-stg-app-1');
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    const id = (again.body.command as { id: string }).id;
    expect(await pass(agent, responsible)).toContain(id);
    expect(await pass(tenantAgent, tenant)).toContain(id);
    expect(await pass(agent, responsible)).not.toContain(id);
    await rows(sql`UPDATE server_services SET agent_seen_at = NULL WHERE name = 'tenant-stg'`);
  });

  it("keeps a write of the tenant's waiting for its approval, out of every pass", async () => {
    const res = await api(tenantOwner, 'POST', `/api/projects/${tenant}/servers/commands`, {
      server: machine,
      service: 'tenant-stg',
      action: 'restart',
      params: { target: 'tenant-stg-app-1' },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const command = res.body.command as { id: string; state: string };
    expect(command.state).toBe('waiting_approval');
    expect(await pass(agent, responsible)).not.toContain(command.id);
  });

  it("refuses to hand the tenant's secrets to the holder: such an order is not served and its claim is refused by name", async () => {
    const [row] = await rows<{ id: string }>(
      sql`INSERT INTO server_commands (project_id, server_name, service_name, environment, action, params, state, mode, decided_at)
          VALUES (${tenant}, ${machine}, 'tenant-stg', 'prod', 'set_env',
                  ${JSON.stringify({ target: 'tenant-stg-app-1', env: { DB_URL: 'secret://db/url' } })}::jsonb,
                  'approved', 'approved', now())
          RETURNING id`,
    );
    if (!row) throw new Error('no planted order');
    expect(await pass(agent, responsible)).not.toContain(row.id);
    const claim = await api(
      agent,
      'POST',
      `/api/projects/${responsible}/servers/commands/${row.id}/claim`,
    );
    expect(claim.status, JSON.stringify(claim.body)).toBe(422);
    expect(claim.body.code).toBe('SERVER_ORDER_OWN_AGENT_ONLY');
    const [still] = await rows<{ state: string }>(
      sql`SELECT state FROM server_commands WHERE id = ${row.id}`,
    );
    expect(still?.state).toBe('approved');
  });

  it("keeps it on the machine's history and in the ordering project's pass", async () => {
    expect(await list(owner, responsible, `?server=${machine}`)).toContain(ordered);
    const again = await statusOrder(machine, 'tenant-stg', 'tenant-stg-app-1');
    const id = (again.body.command as { id: string }).id;
    expect(await list(tenantOwner, tenant, '?state=approved')).toContain(id);
  });
});
