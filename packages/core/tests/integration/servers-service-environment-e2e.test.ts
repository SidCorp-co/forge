// ISS-2245 (FB-1362): a restart of a staging service on the prod cluster read as a production command.
// @direct-test-of packages/core/src/servers/commands.ts
// @direct-test-of packages/core/src/servers/approval.ts
// @direct-test-of packages/core/src/servers/service.ts
// @direct-test-of packages/core/src/servers/service-environment.ts
// @direct-test-of packages/core/src/servers/approvers.ts
// @direct-test-of packages/core/src/servers/read.ts
// @direct-test-of packages/core/src/capability-ports.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const cluster = `rke2-${tag}`;
const staging = `stg-${tag}`;
const devbox = `dev-${tag}`;
let projectId: string;
let owner: string;
let agent: string;
let admin: string;
let adminId: string;

const order = (service: string, server = cluster) =>
  api(owner, 'POST', `/api/projects/${projectId}/servers/commands`, {
    server,
    service,
    action: 'restart',
    params: { target: `deployment/${service}` },
  });

beforeAll(async () => {
  const user = await createTestUser({ verified: true });
  projectId = (await createTestProject(user.id)).id;
  await seedTierPolicy(projectId, { allows: { production: { write: 'approval' } } });
  owner = await userToken(user.id);
  const person = await createTestUser({ verified: true });
  await addProjectMember(projectId, person.id, 'admin');
  adminId = person.id;
  admin = await userToken(person.id);
  const bot = await createTestUser({ kind: 'agent' });
  await addProjectMember(projectId, bot.id, 'admin');
  agent = (
    await mintPat({
      userId: bot.id,
      name: `agent:svc-${tag}`,
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [projectId],
    })
  ).plaintext;
  const machines = [
    {
      name: cluster,
      environment: 'prod',
      services: [{ name: 'stg-hub-api', environment: 'stg' }, { name: 'hub-api' }],
    },
    {
      name: staging,
      environment: 'stg',
      services: [
        { name: 'pay-api', environment: 'prod' },
        { name: 'side-api' },
        { name: 'web-api', environment: 'stg' },
      ],
    },
    { name: devbox, environment: 'dev', services: [{ name: 'try-api' }] },
  ];
  for (const { name, environment, services } of machines) {
    const declared = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
      name,
      approverIds: [user.id],
      role: 'cluster',
      kind: 'k8s',
      mode: 'direct_key',
      environment,
    });
    expect(declared.status, JSON.stringify(declared.body)).toBe(201);
    for (const service of services) {
      const res = await api(owner, 'POST', `/api/projects/${projectId}/servers/${name}/services`, {
        ...service,
        projectId,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }
  }
}, 120_000);

describe("a command is labelled with its service's environment, never its cluster's", () => {
  it('carries staging for a staging service on a prod cluster, and keeps the machine environment the agent signs', async () => {
    const res = await order('stg-hub-api');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.command).toMatchObject({ serviceEnvironment: 'stg', environment: 'prod' });
    const listed = await api(owner, 'GET', `/api/projects/${projectId}/servers/commands`);
    expect(
      (listed.body.commands as { service: string; serviceEnvironment: string }[]).find(
        (c) => c.service === 'stg-hub-api',
      )?.serviceEnvironment,
    ).toBe('stg');
  });

  it('says unknown by name for a service that declares none', async () => {
    const res = await order('hub-api');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.command).toMatchObject({ serviceEnvironment: 'unknown', environment: 'prod' });
  });
});

describe("a write's approval follows its service's environment, never only its machine's", () => {
  const stateOf = async (service: string, server: string) => {
    const res = await order(service, server);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return (res.body.command as { state: string }).state;
  };

  it('waits for approval for a prod service on a staging machine', async () => {
    expect(await stateOf('pay-api', staging)).toBe('waiting_approval');
  });

  it("runs at once for a service of unknown environment: it takes its machine's tier", async () => {
    expect(await stateOf('side-api', staging)).toBe('approved');
    expect(await stateOf('hub-api', cluster)).toBe('waiting_approval');
  });

  it('runs at once for a declared staging service on staging and an unknown one on dev', async () => {
    expect(await stateOf('web-api', staging)).toBe('approved');
    expect(await stateOf('try-api', devbox)).toBe('approved');
  });

  it('runs a restart or deploy of a declared staging service on a prod machine at once (ISS-2402 c6)', async () => {
    expect(await stateOf('stg-hub-api', cluster)).toBe('approved');
    const listedNow = await api(owner, 'GET', `/api/projects/${projectId}/servers/commands`);
    expect(
      (listedNow.body.commands as { service: string; serviceEnvironment: string }[]).find(
        (c) => c.service === 'stg-hub-api',
      )?.serviceEnvironment,
    ).toBe('stg');
  });

  it('still waits for a scale of it, and for a restart of its prod neighbour', async () => {
    const scaled = await api(owner, 'POST', `/api/projects/${projectId}/servers/commands`, {
      server: cluster,
      service: 'stg-hub-api',
      action: 'scale',
      params: { target: 'deployment/stg-hub-api', replicas: 2 },
    });
    expect(scaled.body.command, JSON.stringify(scaled.body)).toMatchObject({
      state: 'waiting_approval',
    });
    expect(await stateOf('hub-api', cluster)).toBe('waiting_approval');
  });

  it('holds an agent declaring a service staging there where the policy holds prod writes, and lets a person who decides the machine’s approvals', async () => {
    const url = `/api/projects/${projectId}/servers/${cluster}/services`;
    const added = await api(agent, 'POST', url, {
      name: 'stg-new',
      projectId,
      environment: 'stg',
    });
    expect(JSON.stringify(added.body)).toContain('TIER_ACT_EXCEEDS');
    expect(await environmentOf(cluster, 'stg-new')).toBeUndefined();
    const patched = await api(agent, 'PATCH', `${url}/hub-api`, { environment: 'stg' });
    expect(patched.status, JSON.stringify(patched.body)).toBe(202);
    expect(patched.body.command).toMatchObject({ state: 'waiting_approval' });
    expect(await environmentOf(cluster, 'hub-api')).toBeNull();
    const byPerson = await api(owner, 'POST', url, {
      name: 'stg-by-person',
      projectId,
      environment: 'stg',
    });
    expect(byPerson.status, JSON.stringify(byPerson.body)).toBe(201);
    expect(await stateOf('stg-by-person', cluster)).toBe('approved');
  });
});

const serviceUrl = (server: string, service: string) =>
  `/api/projects/${projectId}/servers/${server}/services/${service}`;
const listed = async (server: string) =>
  (
    (await api(owner, 'GET', `/api/projects/${projectId}/servers`)).body.servers as {
      name: string;
      services: {
        name: string;
        environment: string | null;
        actions: { action: string; needsApproval: boolean }[];
      }[];
    }[]
  ).find((s) => s.name === server)?.services;
const environmentOf = async (server: string, service: string) =>
  (await listed(server))?.find((v) => v.name === service)?.environment;

describe('the offered actions say what the write will need', () => {
  const restartOf = async (server: string, service: string) =>
    (await listed(server))
      ?.find((v) => v.name === service)
      ?.actions.find((a) => a.action === 'restart')?.needsApproval;

  it('says a declared prod service on a staging machine waits, and its neighbours do not', async () => {
    expect(await restartOf(staging, 'pay-api')).toBe(true);
    expect(await restartOf(staging, 'web-api')).toBe(false);
    expect(await restartOf(staging, 'side-api')).toBe(false);
  });

  it('says the same in the capability check', async () => {
    const res = await api(owner, 'POST', `/api/projects/${projectId}/capabilities/check`, {
      want: 'a staging deploy',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const held = (res.body.check as { held: { name: string; what: string }[] }).held;
    const what = (service: string) =>
      held.find((h) => h.name === `service://${staging}/${service}`)?.what;
    expect(what('pay-api')).toContain('restart waits for an approval');
    expect(what('web-api')).toContain('restart runs at once');
  });
});

describe("an existing service's environment is set through its own door", () => {
  const history = async (service: string) =>
    (
      (await api(owner, 'GET', `/api/projects/${projectId}/servers/commands?limit=200`)).body
        .commands as {
        service: string | null;
        action: string;
        state: string;
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
      }[]
    ).filter((c) => c.service === service && c.action === 'set_service_environment');

  it('declares and raises at once, recorded on the history', async () => {
    const res = await api(agent, 'PATCH', serviceUrl(staging, 'side-api'), { environment: 'prod' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.service).toMatchObject({ environment: 'prod' });
    expect(await history('side-api')).toMatchObject([
      { state: 'succeeded', before: { environment: 'unknown' }, after: { environment: 'prod' } },
    ]);
    expect((await order('side-api', staging)).body.command).toMatchObject({
      state: 'waiting_approval',
    });
  });

  it('holds prod to staging for an approval, and applies it only on the approval', async () => {
    const res = await api(agent, 'PATCH', serviceUrl(staging, 'side-api'), { environment: 'stg' });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.command).toMatchObject({
      action: 'set_service_environment',
      state: 'waiting_approval',
    });
    expect(await environmentOf(staging, 'side-api')).toBe('prod');
    const decide = `/api/projects/${projectId}/servers/commands/${(res.body.command as { id: string }).id}/approve`;
    const self = await api(agent, 'POST', decide, {});
    expect(JSON.stringify(self.body)).toContain('SERVER_COMMAND_SELF_APPROVAL');
    expect(await environmentOf(staging, 'side-api')).toBe('prod');
    const ok = await api(owner, 'POST', decide, {});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.command).toMatchObject({ state: 'succeeded', after: { environment: 'stg' } });
    expect(await environmentOf(staging, 'side-api')).toBe('stg');
    expect((await order('side-api', staging)).body.command).toMatchObject({ state: 'approved' });
  });

  it('leaves the order waiting where the service is gone by the approval', async () => {
    const url = `/api/projects/${projectId}/servers/${staging}/services`;
    await api(owner, 'POST', url, { name: 'brief-api', projectId, environment: 'prod' });
    const res = await api(agent, 'PATCH', serviceUrl(staging, 'brief-api'), { environment: 'dev' });
    const id = (res.body.command as { id: string }).id;
    await api(owner, 'DELETE', serviceUrl(staging, 'brief-api'));
    const gone = await api(
      owner,
      'POST',
      `/api/projects/${projectId}/servers/commands/${id}/approve`,
      {},
    );
    expect(JSON.stringify(gone.body)).toContain('SERVER_SERVICE_UNKNOWN');
    expect(await history('brief-api')).toMatchObject([{ state: 'waiting_approval' }]);
  });

  it('refuses a change to what the service already declares', async () => {
    const res = await api(owner, 'PATCH', serviceUrl(staging, 'web-api'), { environment: 'stg' });
    expect(JSON.stringify(res.body)).toContain('SERVER_UPDATE_EMPTY');
  });

  it('refuses an agent that would drop a prod service and declare it again lower', async () => {
    const gone = await api(agent, 'DELETE', serviceUrl(staging, 'pay-api'));
    expect(gone.status, JSON.stringify(gone.body)).toBe(403);
    expect(JSON.stringify(gone.body)).toContain('SERVER_SERVICE_PROD_HELD');
    const machine = await api(agent, 'DELETE', `/api/projects/${projectId}/servers/${staging}`);
    expect(JSON.stringify(machine.body)).toContain('SERVER_SERVICE_PROD_HELD');
    expect(await environmentOf(staging, 'pay-api')).toBe('prod');
  });
});

describe('ISS-2418 c1, c2: where the policy lets production writes through, an agent lowers and drops a prod service at once, recorded', () => {
  const acts = async (door: string) =>
    rows<{ act: string; detail: Record<string, string> }>(
      sql`SELECT act, detail FROM production_acts
           WHERE project_id = ${projectId}::uuid AND door = ${door} AND agency = 'agent'`,
    );

  it('lifts on a prod machine, lowers a prod service and removes one, each recorded, no person asked', async () => {
    await seedTierPolicy(projectId, {});
    try {
      const url = `/api/projects/${projectId}/servers/${cluster}/services`;
      const added = await api(agent, 'POST', url, {
        name: 'stg-open',
        projectId,
        environment: 'stg',
      });
      expect(added.status, JSON.stringify(added.body)).toBe(201);
      const patched = await api(agent, 'PATCH', serviceUrl(cluster, 'hub-api'), {
        environment: 'stg',
      });
      expect(patched.status, JSON.stringify(patched.body)).toBe(200);
      expect(await environmentOf(cluster, 'hub-api')).toBe('stg');
      expect(await acts('server.set_service_environment')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ detail: { service: 'stg-open', environment: 'stg' } }),
          expect.objectContaining({ detail: { service: 'hub-api', environment: 'stg' } }),
        ]),
      );
      const gone = await api(agent, 'DELETE', serviceUrl(staging, 'pay-api'));
      expect(gone.status, JSON.stringify(gone.body)).toBe(200);
      expect(await acts('server.remove_service')).toMatchObject([
        { detail: { services: 'pay-api' } },
      ]);
    } finally {
      await seedTierPolicy(projectId, { allows: { production: { write: 'approval' } } });
    }
  });

  it('still refuses by name where the policy refuses a production configure', async () => {
    await seedTierPolicy(projectId, { allows: { production: { configure: 'refuse' } } });
    try {
      const res = await api(agent, 'PATCH', serviceUrl(staging, 'side-api'), {
        environment: 'prod',
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const lowered = await api(agent, 'PATCH', serviceUrl(staging, 'side-api'), {
        environment: 'dev',
      });
      expect(JSON.stringify(lowered.body)).toContain('TIER_ACT_EXCEEDS');
      expect(await environmentOf(staging, 'side-api')).toBe('prod');
    } finally {
      await seedTierPolicy(projectId, { allows: { production: { write: 'approval' } } });
    }
  });
});

describe('ISS-2418 c1, c2: a person lowering or removing a prod service follows the tier policy like an agent, recorded', () => {
  const acts = async (door: string, service: string) =>
    rows<{ agency: string; actor_id: string | null; detail: Record<string, string> }>(
      sql`SELECT agency, actor_id, detail FROM production_acts
           WHERE project_id = ${projectId}::uuid AND door = ${door}
             AND (detail->>'service' = ${service} OR detail->>'services' = ${service})`,
    );
  const add = (server: string, name: string, environment?: string) =>
    api(owner, 'POST', `/api/projects/${projectId}/servers/${server}/services`, {
      name,
      projectId,
      ...(environment ? { environment } : {}),
    });

  it('c1: under the starting policy a person outside the approver set lowers and lifts at once, no second person; c2: each is recorded as theirs', async () => {
    await add(staging, 'own-api', 'prod');
    await add(cluster, 'own-lift');
    await seedTierPolicy(projectId, {});
    try {
      const lowered = await api(admin, 'PATCH', serviceUrl(staging, 'own-api'), {
        environment: 'stg',
      });
      expect(lowered.status, JSON.stringify(lowered.body)).toBe(200);
      expect(await environmentOf(staging, 'own-api')).toBe('stg');
      const lifted = await api(admin, 'PATCH', serviceUrl(cluster, 'own-lift'), {
        environment: 'stg',
      });
      expect(lifted.status, JSON.stringify(lifted.body)).toBe(200);
      expect(await environmentOf(cluster, 'own-lift')).toBe('stg');
      for (const service of ['own-api', 'own-lift']) {
        expect(await acts('server.set_service_environment', service)).toMatchObject([
          { agency: 'human', actor_id: adminId, detail: { environment: 'stg' } },
        ]);
      }
      await add(staging, 'own-gone', 'prod');
      const gone = await api(admin, 'DELETE', serviceUrl(staging, 'own-gone'));
      expect(gone.status, JSON.stringify(gone.body)).toBe(200);
      expect(await acts('server.remove_service', 'own-gone')).toMatchObject([
        { agency: 'human', actor_id: adminId },
      ]);
    } finally {
      await seedTierPolicy(projectId, { allows: { production: { write: 'approval' } } });
    }
  });

  it('where the policy holds production writes, a person’s lowering waits for an approver and a lift outside the set is refused by name, teaching the room word', async () => {
    await add(staging, 'held-api', 'prod');
    await add(cluster, 'held-lift');
    const lowered = await api(admin, 'PATCH', serviceUrl(staging, 'held-api'), {
      environment: 'stg',
    });
    expect(lowered.status, JSON.stringify(lowered.body)).toBe(202);
    expect(lowered.body.command).toMatchObject({ state: 'waiting_approval' });
    expect(await environmentOf(staging, 'held-api')).toBe('prod');
    const lifted = await api(admin, 'PATCH', serviceUrl(cluster, 'held-lift'), {
      environment: 'stg',
    });
    const said = JSON.stringify(lifted.body);
    expect(said).toContain('SERVER_SERVICE_LIFT_REFUSED');
    expect(said).toContain('support/tier-approvals');
    expect(await environmentOf(cluster, 'held-lift')).toBeNull();
    expect(await acts('server.set_service_environment', 'held-lift')).toHaveLength(0);
  });
});
