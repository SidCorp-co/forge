// REQ-152 BC-8 (ISS-2280 c99): a master orders a new compose service for its own project on a docker machine,
// its config files filled from the project's secret:// values handed at claim; the order and record hold the references only.
// @direct-test-of packages/core/src/servers/compose-service.ts
// @direct-test-of packages/core/src/servers/order-secrets.ts
// @direct-test-of packages/core/src/servers/order-shapes.ts
// @direct-test-of packages/core/src/servers/commands.ts

import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { api, type Body, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { writeNamedSecret } from '../helpers/named-secret.js';

const PLANTED = `planted-mon-token-${randomUUID().slice(0, 12)}`;
const REF = 'secret://epod/monitoring-token';
const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const dev = `dev-docker-${tag}`;
const prod = `prod-docker-${tag}`;
let projectId: string;
let otherId: string;
let owner: string;
let member: string;

const ORDER = {
  name: 'host-agent',
  image: 'grafana/alloy:v1.5.0',
  ports: ['12345:12345'],
  volumes: ['/var/log:/host/log:ro'],
  files: [
    {
      path: 'config.alloy',
      mount: '/etc/alloy/config.alloy',
      content: `remote "prom" {\n  url = "https://prom.example.test/push"\n  token = "${REF}"\n}\n`,
    },
  ],
};
const base = () => `/api/projects/${projectId}/servers/commands`;
const add = (server: string, params: Record<string, unknown>) =>
  api(member, 'POST', base(), { server, service: server, action: 'add_service', params });
const count = async () =>
  Number(
    (
      await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM server_commands WHERE project_id = ${projectId} AND action = 'add_service'`,
      )
    )[0]?.n,
  );

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  projectId = (await createTestProject(ownerUser.id)).id;
  otherId = (await createTestProject(ownerUser.id)).id;
  await addProjectMember(projectId, ownerUser.id, 'admin');
  await addProjectMember(projectId, memberUser.id, 'member');
  owner = await userToken(ownerUser.id);
  member = await userToken(memberUser.id);
  for (const [name, environment] of [
    [dev, 'dev'],
    [prod, 'prod'],
  ] as const) {
    const made = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
      name,
      approverIds: [ownerUser.id],
      role: 'monitoring',
      kind: 'docker',
      environment,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
  }
  const theirs = await api(owner, 'POST', `/api/projects/${projectId}/servers/${dev}/services`, {
    name: 'their-agent',
    projectId: otherId,
  });
  expect(theirs.status, JSON.stringify(theirs.body)).toBe(201);
  const stored = await writeNamedSecret(owner, projectId, 'epod', 'monitoring-token', PLANTED);
  expect(stored.status, JSON.stringify(stored.body)).toBeLessThan(300);
}, 120_000);

describe('a new compose service on a machine its grant covers (BC-8)', () => {
  it('off prod it is ordered at once; the claim hands the value, and the order, report and history hold only the reference', async () => {
    const ordered = await add(dev, ORDER);
    expect(ordered.status, JSON.stringify(ordered.body)).toBe(201);
    const command = ordered.body.command as Body & { id: string };
    expect(command).toMatchObject({ action: 'add_service', state: 'approved' });
    const claim = await api(member, 'POST', `${base()}/${command.id}/claim`, {});
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    expect(claim.body.values).toEqual({ [REF]: PLANTED });
    expect(JSON.stringify(claim.body.command)).toContain(REF);
    expect(JSON.stringify(claim.body.command)).not.toContain(PLANTED);
    const report = await api(member, 'POST', `${base()}/${command.id}/report`, {
      signature: claim.body.signature,
      ok: true,
      after: { service: 'host-agent', files: ['config.alloy'] },
      result: `host-agent added to compose project epod; config.alloy written with token ${PLANTED}`,
    });
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    const history = await api(owner, 'GET', `${base()}?server=${dev}`);
    expect(JSON.stringify(history.body)).not.toContain(PLANTED);
    const [row] = await rows<{ t: string }>(
      sql`SELECT row_to_json(c)::text AS t FROM server_commands c WHERE c.id = ${command.id}`,
    );
    expect(row?.t).toContain(REF);
    expect(row?.t).not.toContain(PLANTED);
  });

  it('on prod it is refused by name, naming the server and environment, and nothing is written', async () => {
    const before = await count();
    const res = await add(prod, ORDER);
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(JSON.stringify(res.body)).toContain('SERVER_SERVICE_PROD_ACT_REFUSED');
    expect(JSON.stringify(res.body)).toContain(`server ${prod} (production)`);
    expect(await count()).toBe(before);
  });

  it('takes env, networks and a basic-auth host, their secrets handed at claim alone (ISS-2402 c8)', async () => {
    const ordered = await add(dev, {
      name: 'mailpit',
      image: 'axllent/mailpit:v1.20.0',
      env: { MP_MAX_MESSAGES: '500', MP_SMTP_AUTH: REF },
      networks: ['coolify'],
      basicAuth: { host: 'mail.stg.example.test', user: 'qa', password: REF },
    });
    expect(ordered.status, JSON.stringify(ordered.body)).toBe(201);
    const command = ordered.body.command as Body & { id: string };
    expect(command.state).toBe('approved');
    const claim = await api(member, 'POST', `${base()}/${command.id}/claim`, {});
    expect(claim.body.values).toEqual({ [REF]: PLANTED });
    expect(JSON.stringify(claim.body.command)).not.toContain(PLANTED);
    for (const bad of [
      { env: { API_KEY: 'sk_live_planted_for_servers_test_5cabe1' } },
      { basicAuth: { host: 'mail.stg.example.test', user: 'qa', password: 'typed-in' } },
      { networks: ['a b'] },
    ]) {
      const res = await add(dev, { name: 'mail2', image: 'axllent/mailpit:v1.20.0', ...bad });
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(JSON.stringify(res.body)).not.toContain('sk_live_planted');
    }
  });

  it('an unknown secret is refused by name and nothing is written', async () => {
    const before = await count();
    const res = await add(dev, {
      ...ORDER,
      name: 'other-agent',
      files: [
        { path: 'x.yaml', mount: '/etc/x.yaml', content: 'token: secret://epod/no-such-token\n' },
      ],
    });
    expect(res.status).toBe(409);
    const body = JSON.stringify(res.body);
    expect(body).toContain('SERVER_COMMAND_SECRET_UNKNOWN');
    expect(body).toContain('secret://epod/no-such-token');
    expect(await count()).toBe(before);
  });

  it('a service another project owns on the machine is refused by name and nothing is written', async () => {
    const before = await count();
    const res = await add(dev, { ...ORDER, name: 'their-agent' });
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain('SERVER_SERVICE_OF_OTHER_PROJECT');
    expect(await count()).toBe(before);
  });

  it('a shape the verb does not take, or a value typed into a file, is refused by name and nothing is written', async () => {
    const before = await count();
    const privileged = await add(dev, { ...ORDER, privileged: true });
    expect(privileged.status).toBe(422);
    expect(JSON.stringify(privileged.body)).toContain('SERVER_COMMAND_PARAM_SHAPE');
    const outside = await add(dev, { ...ORDER, volumes: ['/etc/../root:/r'] });
    expect(JSON.stringify(outside.body)).toContain('SERVER_COMMAND_PARAM_SHAPE');
    const typed = await add(dev, {
      ...ORDER,
      files: [
        {
          path: 'c.env',
          mount: '/etc/c.env',
          content: 'API_KEY=sk_live_planted_for_servers_test_5cabe1\n',
        },
      ],
    });
    expect(typed.status).toBe(422);
    expect(JSON.stringify(typed.body)).toContain('SERVER_COMMAND_PARAM_SECRET');
    expect(JSON.stringify(typed.body)).not.toContain('sk_live_planted_for_servers_test');
    expect(await count()).toBe(before);
  });
});
