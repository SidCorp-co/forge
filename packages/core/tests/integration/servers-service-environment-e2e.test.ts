// ISS-2245 (FB-1362): a restart of a staging service on the prod cluster read as a production command.
// @direct-test-of packages/core/src/servers/commands.ts
// @direct-test-of packages/core/src/servers/service.ts
// @direct-test-of packages/core/src/servers/read.ts

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { createTestProject, createTestUser } from '../helpers/factories.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const cluster = `rke2-${tag}`;
let projectId: string;
let owner: string;

const order = (service: string) =>
  api(owner, 'POST', `/api/projects/${projectId}/servers/commands`, {
    server: cluster,
    service,
    action: 'restart',
    params: { target: `deployment/${service}` },
  });

beforeAll(async () => {
  const user = await createTestUser({ verified: true });
  projectId = (await createTestProject(user.id)).id;
  owner = await userToken(user.id);
  const declared = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: cluster,
    approverIds: [user.id],
    role: 'cluster',
    kind: 'k8s',
    mode: 'direct_key',
    environment: 'prod',
  });
  expect(declared.status, JSON.stringify(declared.body)).toBe(201);
  for (const service of [{ name: 'stg-hub-api', environment: 'stg' }, { name: 'hub-api' }]) {
    const res = await api(owner, 'POST', `/api/projects/${projectId}/servers/${cluster}/services`, {
      ...service,
      projectId,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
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
