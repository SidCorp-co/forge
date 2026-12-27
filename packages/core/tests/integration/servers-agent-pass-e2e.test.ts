// ISS-2280 (roto 12-25): sidcorp-mail's agent was served another project's command on a machine it
// is responsible for, and claiming it was refused SERVER_COMMAND_UNKNOWN about 4,300 times.
// @direct-test-of packages/core/src/servers/commands.ts
// @direct-test-of packages/core/src/servers/routes.ts

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';

const machine = `shared-${randomUUID().slice(0, 6).replace(/[0-9]/g, 'x')}`;
let responsible: string;
let tenant: string;
let owner: string;
let tenantOwner: string;
let agent: string;
let ordered: string;

const list = async (token: string, project: string, query: string) => {
  const res = await api(token, 'GET', `/api/projects/${project}/servers/commands${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.commands as { id: string }[]).map((c) => c.id);
};

beforeAll(async () => {
  const a = await createTestUser({ verified: true });
  const t = await createTestUser({ verified: true });
  const bot = await createTestUser({ kind: 'agent' });
  responsible = (await createTestProject(a.id)).id;
  tenant = (await createTestProject(t.id)).id;
  await addProjectMember(responsible, bot.id, 'member');
  owner = await userToken(a.id);
  tenantOwner = await userToken(t.id);
  agent = await patToken(bot.id, [responsible]);
  const declared = await api(owner, 'POST', `/api/projects/${responsible}/servers`, {
    name: machine,
    approverIds: [a.id],
    role: 'cluster',
    kind: 'k8s',
    mode: 'direct_key',
    environment: 'dev',
  });
  expect(declared.status, JSON.stringify(declared.body)).toBe(201);
  const service = await api(
    owner,
    'POST',
    `/api/projects/${responsible}/servers/${machine}/services`,
    { name: 'tenant-api', projectId: tenant },
  );
  expect(service.status, JSON.stringify(service.body)).toBe(201);
  const res = await api(tenantOwner, 'POST', `/api/projects/${tenant}/servers/commands`, {
    server: machine,
    service: 'tenant-api',
    action: 'logs',
    params: { target: 'deployment/tenant-api' },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  ordered = (res.body.command as { id: string }).id;
}, 120_000);

describe('an agent is served only commands it can claim', () => {
  it("leaves another project's command out of the pass, and the claim door agrees", async () => {
    expect(await list(agent, responsible, '?state=approved&limit=100')).not.toContain(ordered);
    const claim = await api(
      agent,
      'POST',
      `/api/projects/${responsible}/servers/commands/${ordered}/claim`,
    );
    expect(claim.body.code).toBe('SERVER_COMMAND_UNKNOWN');
  });

  it("keeps it on the machine's history and in the ordering project's pass", async () => {
    expect(await list(owner, responsible, `?server=${machine}`)).toContain(ordered);
    expect(await list(tenantOwner, tenant, '?state=approved')).toContain(ordered);
  });
});
