// REQ-152 BC-8 (ISS-2280 c99): an added service is the project's own, later orders resolve it, remove_service
// takes it away; a failed add records nothing, and on prod each waits for a person.
// @direct-test-of packages/core/src/servers/compose-service.ts
// @direct-test-of packages/core/src/servers/commands.ts
// @direct-test-of packages/core/src/servers/order-shapes.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, type Body, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const dev = `dev-docker-${tag}`;
const prod = `prod-docker-${tag}`;
let projectId: string;
let owner: string;
let member: string;

const base = () => `/api/projects/${projectId}/servers/commands`;
const order = (server: string, action: string, params: Record<string, unknown>, service?: string) =>
  api(member, 'POST', base(), { server, action, params, ...(service ? { service } : {}) });
const add = (server: string, name: string) =>
  order(server, 'add_service', { name, image: 'grafana/alloy:v1.5.0' }, server);
const record = async (server: string, name: string) =>
  rows<{ project_id: string; added_by_command_id: string | null; environment: string | null }>(
    sql`SELECT ss.project_id, ss.added_by_command_id, ss.environment FROM server_services ss
        JOIN servers s ON s.id = ss.server_id WHERE s.name = ${server} AND ss.name = ${name}`,
  );

async function run(id: string, ok: boolean): Promise<Body> {
  const claim = await api(member, 'POST', `${base()}/${id}/claim`, {});
  expect(claim.status, JSON.stringify(claim.body)).toBe(200);
  const report = await api(member, 'POST', `${base()}/${id}/report`, {
    signature: claim.body.signature,
    ok,
    result: ok ? 'done' : 'docker compose up exited 1: pull access denied',
  });
  expect(report.status, JSON.stringify(report.body)).toBe(200);
  return report.body.command as Body;
}

async function ordered(res: { status: number; body: Body }, state: string): Promise<string> {
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const command = res.body.command as Body & { id: string };
  expect(command.state).toBe(state);
  return command.id;
}

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  projectId = (await createTestProject(ownerUser.id)).id;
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
}, 120_000);

describe('the service an add_service creates is owned by the project (BC-8)', () => {
  it('a succeeded add records it as the project service, marked with its order, and a restart on it resolves', async () => {
    const id = await ordered(await add(dev, 'host-agent'), 'approved');
    await run(id, true);
    expect(await record(dev, 'host-agent')).toEqual([
      { project_id: projectId, added_by_command_id: id, environment: null },
    ]);
    const restart = await order(dev, 'restart', { target: 'x-host-agent-1' }, 'host-agent');
    expect(restart.status, JSON.stringify(restart.body)).toBe(201);
    expect(restart.body.command).toMatchObject({ service: 'host-agent', state: 'approved' });
  });

  it('a failed add records nothing, and a restart on its name is refused by name', async () => {
    await run(await ordered(await add(dev, 'broken-agent'), 'approved'), false);
    expect(await record(dev, 'broken-agent')).toEqual([]);
    const restart = await order(dev, 'restart', { target: 'x-broken-agent-1' }, 'broken-agent');
    expect(JSON.stringify(restart.body)).toContain('SERVER_SERVICE_UNKNOWN');
  });

  it('an add of a name the machine already holds for the project is refused by name', async () => {
    const res = await add(dev, 'host-agent');
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('SERVER_SERVICE_NAME_TAKEN');
  });

  it('a remove of a service no add created, or of another field, is refused by name and orders nothing', async () => {
    const own = await order(dev, 'remove_service', { name: dev });
    expect(own.status).toBe(409);
    expect(JSON.stringify(own.body)).toContain('SERVER_SERVICE_NOT_ADDED');
    const shape = await order(dev, 'remove_service', { name: 'host-agent', volumes: true });
    expect(JSON.stringify(shape.body)).toContain('SERVER_COMMAND_PARAM_SHAPE');
    const other = await order(dev, 'remove_service', { name: 'host-agent' }, dev);
    expect(JSON.stringify(other.body)).toContain('SERVER_COMMAND_PARAM_SHAPE');
    expect(await record(dev, dev)).toHaveLength(1);
  });

  it('a remove leaves no record, and a restart after it is refused by name', async () => {
    await run(
      await ordered(await order(dev, 'remove_service', { name: 'host-agent' }), 'approved'),
      true,
    );
    expect(await record(dev, 'host-agent')).toEqual([]);
    const restart = await order(dev, 'restart', { target: 'x-host-agent-1' }, 'host-agent');
    expect(JSON.stringify(restart.body)).toContain('SERVER_SERVICE_UNKNOWN');
  });

  it('a failed remove keeps the record, so it can be ordered again', async () => {
    await run(await ordered(await add(dev, 'sticky-agent'), 'approved'), true);
    await run(
      await ordered(await order(dev, 'remove_service', { name: 'sticky-agent' }), 'approved'),
      false,
    );
    expect(await record(dev, 'sticky-agent')).toHaveLength(1);
  });

  it('on prod the add and the remove each wait for a person, and nothing is claimed before', async () => {
    const addId = await ordered(await add(prod, 'host-agent'), 'waiting_approval');
    expect((await api(owner, 'POST', `${base()}/${addId}/approve`, {})).status).toBe(200);
    await run(addId, true);
    expect(await record(prod, 'host-agent')).toHaveLength(1);
    const removeId = await ordered(
      await order(prod, 'remove_service', { name: 'host-agent' }),
      'waiting_approval',
    );
    const early = await api(member, 'POST', `${base()}/${removeId}/claim`, {});
    expect(early.status).toBe(409);
    expect(await record(prod, 'host-agent')).toHaveLength(1);
    expect((await api(owner, 'POST', `${base()}/${removeId}/approve`, {})).status).toBe(200);
    await run(removeId, true);
    expect(await record(prod, 'host-agent')).toEqual([]);
  });
});
