/**
 * A machine role is prose and an infra agent's reported result is read for credential structure (ISS-1889)
 * (ISS-1847, REQ-126 BC-8, round 6), through the app against real Postgres.
 *
 * @direct-test-of packages/core/src/servers/service.ts
 * @direct-test-of packages/core/src/servers/commands.ts
 */

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, type Body, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;

let projectId: string;
let owner: string;
let member: string;

const list = (body: Body, key: string) => body[key] as Record<string, unknown>[];
const order = (token: string, server: string, action: string, params?: unknown) =>
  api(token, 'POST', `/api/projects/${projectId}/servers/commands`, {
    server,
    action,
    ...(params === undefined ? {} : { params }),
  });

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  projectId = (await createTestProject(ownerUser.id)).id;
  await addProjectMember(projectId, memberUser.id, 'member');
  owner = await userToken(ownerUser.id);
  member = await userToken(memberUser.id);
  const res = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: name('dev-k8s'),
    role: 'api',
    kind: 'k8s',
    mode: 'direct_key',
    environment: 'dev',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}, 120_000);

describe('a machine role and an agent report are screened like the order (ISS-1847 c8 round 6)', () => {
  it('refuses a credential in a role on declare and on update, and nothing is stored', async () => {
    const taken = name('role-leak');
    for (const role of [
      'DB_PASSWORD=Secret123',
      'db root pw: Secret123',
      'root password: Secret123',
    ]) {
      const res = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
        name: taken,
        role,
        kind: 'host',
        environment: 'dev',
      });
      expect(res.status, role).toBe(422);
      expect(JSON.stringify(res.body)).toContain('SERVER_COMMAND_PARAM_SHAPE');
      expect(JSON.stringify(res.body)).toContain('write a reason, not a value');
      expect(JSON.stringify(res.body)).not.toContain('Secret123');
    }
    const upd = await api(owner, 'PATCH', `/api/projects/${projectId}/servers/${name('dev-k8s')}`, {
      role: 'root password: Secret123',
    });
    expect(upd.status).toBe(422);
    const read = await api(owner, 'GET', `/api/projects/${projectId}/servers`);
    const servers = list(read.body, 'servers');
    expect(servers.some((x) => x.name === taken)).toBe(false);
    expect(servers.find((x) => x.name === name('dev-k8s'))).toMatchObject({ role: 'api' });
  });

  it('refuses a credential in a reported result, names the next step, and takes the clean report after', async () => {
    const ordered = await order(member, name('dev-k8s'), 'status', { target: 'deployment/worker' });
    const id = (ordered.body.command as { id: string }).id;
    const base = `/api/projects/${projectId}/servers/commands/${id}`;
    const claim = await api(member, 'POST', `${base}/claim`, {});
    const signature = claim.body.signature as string;
    const leaked = await api(member, 'POST', `${base}/report`, {
      signature,
      ok: true,
      result: 'connected with redis://:Secret123@cache:6379 ok',
    });
    expect(leaked.status).toBe(422);
    expect(JSON.stringify(leaked.body)).toContain('report again');
    const clean = await api(member, 'POST', `${base}/report`, {
      signature,
      ok: true,
      result: 'status read; the database login was not echoed',
    });
    expect(clean.status, JSON.stringify(clean.body)).toBe(200);
    expect(clean.body.command).toMatchObject({ state: 'succeeded' });
  });

  it('screens the values of a reported before and after like the order params, and takes the clean report after (round 7)', async () => {
    const ordered = await order(member, name('dev-k8s'), 'status', { target: 'deployment/worker' });
    const id = (ordered.body.command as { id: string }).id;
    const base = `/api/projects/${projectId}/servers/commands/${id}`;
    const claim = await api(member, 'POST', `${base}/claim`, {});
    const signature = claim.body.signature as string;
    const planted: [string, Record<string, unknown>][] = [
      ['before', { url: 'redis://:Secret123@cache:6379' }],
      ['after', { env: { DATABASE_URL: 'postgres://app:Secret123@db:5432/hub' } }],
      ['after', { 'creds admin/Secret123': 'x', url: 'amqp://app:Secret123@mq:5672/' }],
      ['before', { log_tail: `token gh${'p_'}0123456789abcdefghijABCDEFGHIJ012345` }],
      ['before', { aws: `AK${'IA'}0123456789ABCDEF` }],
    ];
    for (const [label, value] of planted) {
      const res = await api(member, 'POST', `${base}/report`, {
        signature,
        ok: true,
        [label]: value,
        result: 'status read',
      });
      expect(res.status, JSON.stringify(value)).toBe(422);
      expect(JSON.stringify(res.body)).toContain('SERVER_COMMAND_PARAM_SECRET');
      expect(JSON.stringify(res.body)).toContain('report again');
      expect(JSON.stringify(res.body)).not.toContain('Secret123');
    }
    const clean = await api(member, 'POST', `${base}/report`, {
      signature,
      ok: true,
      before: { replicas: 1, env: { IMAGE: 'app:Release2024', ACCOUNT_PATH: 'billing/Version2' } },
      after: { replicas: 2 },
      result: 'scaled to 2',
    });
    expect(clean.status, JSON.stringify(clean.body)).toBe(200);
    const read = await api(member, 'GET', `/api/projects/${projectId}/servers/commands`);
    expect(JSON.stringify(read.body)).not.toContain('Secret123');
  });
});
