/**
 * A claimed order carries the params it was stored with (ISS-1959): the door types them, so the
 * agent never receives a withheld placeholder as the value to run.
 *
 * @direct-test-of packages/core/src/servers/commands.ts
 * @direct-test-of packages/core/src/servers/order-shapes.ts
 */

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;
let projectId: string;
let owner: string;
let member: string;

const order = (token: string, server: string, action: string, params: unknown) =>
  api(token, 'POST', `/api/projects/${projectId}/servers/commands`, { server, action, params });

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  projectId = (await createTestProject(ownerUser.id)).id;
  await addProjectMember(projectId, memberUser.id, 'member');
  owner = await userToken(ownerUser.id);
  member = await userToken(memberUser.id);
  for (const [n, kind, environment] of [
    ['dev-k8s', 'k8s', 'dev'],
    ['prod-host', 'host', 'prod'],
  ] as const) {
    const res = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
      name: name(n),
      role: 'api',
      kind,
      ...(kind === 'k8s' ? { mode: 'direct_key' } : {}),
      environment,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
}, 120_000);

describe('a claimed order carries its stored params, never a withheld placeholder (ISS-1959)', () => {
  const claimOf = (token: string, id: string) =>
    api(token, 'POST', `/api/projects/${projectId}/servers/commands/${id}/claim`, {});

  it('refuses a typed value under a secret-named key at the door, storing nothing', async () => {
    const res = await order(member, name('dev-k8s'), 'set_env', {
      target: 'deployment/api',
      env: { DB_PASSWORD: '98127312' },
    });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('secret://<name>');
    expect(JSON.stringify(res.body)).not.toContain('98127312');
  });

  it('hands the agent the params the order was stored with', async () => {
    const dev = name('dev-k8s');
    const setEnv = {
      target: 'deployment/api',
      env: { DB_PASSWORD: 'secret://hub-db-pw', WORKERS: '4' },
    };
    const backup = { target: 'deployment/api', db: 'hub', user: 'backup_user' };
    for (const [action, p] of [
      ['set_env', setEnv],
      ['backup_db', backup],
    ] as const) {
      const ordered = await order(member, dev, action, p);
      expect(ordered.status, JSON.stringify(ordered.body)).toBe(201);
      const claim = await claimOf(member, (ordered.body.command as { id: string }).id);
      expect(claim.status, JSON.stringify(claim.body)).toBe(200);
      expect((claim.body.command as { params: unknown }).params).toEqual(p);
      expect(JSON.stringify(claim.body.command)).not.toContain('withheld');
    }
  });

  it('hands the agent a host restart target as ordered', async () => {
    const ordered = await order(owner, name('prod-host'), 'restart', { target: 'systemd:nginx' });
    expect(ordered.status, JSON.stringify(ordered.body)).toBe(201);
    const id = (ordered.body.command as { id: string }).id;
    const claim = await claimOf(owner, id);
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    expect((claim.body.command as { params: unknown }).params).toEqual({ target: 'systemd:nginx' });
  });
});
