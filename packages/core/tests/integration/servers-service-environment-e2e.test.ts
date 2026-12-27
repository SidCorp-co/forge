// ISS-2245 (FB-1362): a restart of a staging service on the prod cluster read as a production command.
// @direct-test-of packages/core/src/servers/commands.ts
// @direct-test-of packages/core/src/servers/approval.ts
// @direct-test-of packages/core/src/servers/service.ts
// @direct-test-of packages/core/src/servers/read.ts

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { createTestProject, createTestUser } from '../helpers/factories.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const cluster = `rke2-${tag}`;
const staging = `stg-${tag}`;
const devbox = `dev-${tag}`;
let projectId: string;
let owner: string;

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
  owner = await userToken(user.id);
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

  it('waits for approval for a service of unknown environment on a machine that is not dev', async () => {
    expect(await stateOf('side-api', staging)).toBe('waiting_approval');
  });

  it('runs at once for a declared staging service on staging and an unknown one on dev', async () => {
    expect(await stateOf('web-api', staging)).toBe('approved');
    expect(await stateOf('try-api', devbox)).toBe('approved');
  });

  it('still waits for a staging service on a prod machine: the service never loosens the machine', async () => {
    expect(await stateOf('stg-hub-api', cluster)).toBe('waiting_approval');
  });
});
