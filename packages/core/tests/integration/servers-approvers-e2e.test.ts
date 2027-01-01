/**
 * A machine's own approver set (ISS-1868, REQ-126 BC-6), through the app against real Postgres: a prod
 * write or credential grant on a machine that names approvers is decided only by one of them; a holder
 * of servers.approve outside the set is refused naming the machine and who may decide; a machine with no
 * set refuses every approval; only a project admin writes the set, and each change leaves a history row.
 *
 * @direct-test-of packages/core/src/servers/approvers.ts
 * @direct-test-of packages/core/src/servers/commands.ts
 * @direct-test-of packages/core/src/servers/access.ts
 * @direct-test-of packages/core/src/servers/grants.ts
 * @direct-test-of packages/core/src/servers/service.ts
 * @direct-test-of packages/core/src/servers/read.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, type Body, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;

let projectId: string;
let ownerId: string;
let rotoId: string;
let memberId: string;
let owner: string;
let roto: string;
let member: string;

const OWNER_NAME = 'Olga Owner';

const servers = () => `/api/projects/${projectId}/servers`;
const list = (body: Body, key: string) => body[key] as Record<string, unknown>[];

async function declare(server: string, approverIds?: string[]) {
  const res = await api(owner, 'POST', servers(), {
    name: server,
    role: 'api',
    kind: 'host',
    environment: 'prod',
    ...(approverIds ? { approverIds } : {}),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

async function waiting(server: string): Promise<string> {
  const res = await api(member, 'POST', `${servers()}/commands`, {
    server,
    action: 'restart',
    params: { target: 'nginx' },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect(res.body.command).toMatchObject({ state: 'waiting_approval' });
  return (res.body.command as { id: string }).id;
}

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const rotoUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  projectId = (await createTestProject(ownerUser.id)).id;
  await seedTierPolicy(projectId, { allows: { production: { write: 'approval' } } });
  await addProjectMember(projectId, rotoUser.id, 'admin');
  await addProjectMember(projectId, memberUser.id, 'member');
  ownerId = ownerUser.id;
  rotoId = rotoUser.id;
  memberId = memberUser.id;
  await rows(sql`UPDATE users SET display_name = ${OWNER_NAME} WHERE id = ${ownerId}`);
  owner = await userToken(ownerUser.id);
  roto = await userToken(rotoUser.id);
  member = await userToken(memberUser.id);
  await declare(name('rke2'), [ownerId]);
  await declare(name('host04'), [ownerId, rotoId]);
  await declare(name('plain'));
}, 120_000);

describe('a prod command on a machine with a set is decided only by a member of it', () => {
  it('refuses an approve and a reject by a servers.approve holder outside the set, by name', async () => {
    const id = await waiting(name('rke2'));
    const at = `${servers()}/commands/${id}`;
    for (const verb of ['approve', 'reject']) {
      const res = await api(roto, 'POST', `${at}/${verb}`, {});
      expect(res.status, `${verb} ${JSON.stringify(res.body)}`).toBe(403);
      const text = JSON.stringify(res.body);
      expect(text).toContain('SERVER_APPROVER_NOT_IN_SET');
      expect(text).toContain(name('rke2'));
      expect(text).toContain(`only ${OWNER_NAME} may decide on it`);
      expect(text).not.toContain(ownerId);
    }
    const still = await api(owner, 'GET', `${servers()}/commands?server=${name('rke2')}`);
    expect(list(still.body, 'commands').find((c) => c.id === id)).toMatchObject({
      state: 'waiting_approval',
    });
    const ok = await api(owner, 'POST', `${at}/approve`, {});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('lets a named holder decide', async () => {
    const named = await api(
      roto,
      'POST',
      `${servers()}/commands/${await waiting(name('host04'))}/approve`,
      {},
    );
    expect(named.status, JSON.stringify(named.body)).toBe(200);
  });

  it('refuses every approval on a machine with no approver set, by name, for a person and for an agent', async () => {
    const id = await waiting(name('plain'));
    const at = `${servers()}/commands/${id}`;
    const agentUser = await createTestUser({ kind: 'agent' });
    await addProjectMember(projectId, agentUser.id, 'admin');
    const agent = await patToken(agentUser.id, [projectId]);
    for (const [who, token] of [
      ['roto', roto],
      ['owner', owner],
      ['agent', agent],
    ] as const) {
      for (const verb of ['approve', 'reject']) {
        const res = await api(token, 'POST', `${at}/${verb}`, {});
        const text = JSON.stringify(res.body);
        expect(res.status, `${who} ${verb} ${text}`).toBe(403);
        expect(text).toContain('SERVER_NO_APPROVER');
        expect(text).toContain(name('plain'));
      }
    }
    const still = await api(owner, 'GET', `${servers()}/commands?server=${name('plain')}`);
    expect(list(still.body, 'commands').find((c) => c.id === id)).toMatchObject({
      state: 'waiting_approval',
    });
  });

  it('refuses an Auto grant by one outside the set, for the machine and for the whole cell', async () => {
    const body = {
      environment: 'prod',
      action: 'restart',
      granteeId: memberId,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    const one = await api(roto, 'POST', `${servers()}/auto-grants`, {
      ...body,
      server: name('rke2'),
    });
    expect(one.status).toBe(403);
    expect(JSON.stringify(one.body)).toContain('SERVER_APPROVER_NOT_IN_SET');
    const wide = await api(roto, 'POST', `${servers()}/auto-grants`, body);
    expect(JSON.stringify(wide.body)).toContain('SERVER_APPROVER_NOT_IN_SET');
    const named = await api(roto, 'POST', `${servers()}/auto-grants`, {
      ...body,
      server: name('host04'),
    });
    expect(named.status, JSON.stringify(named.body)).toBe(201);
  });

  it("refuses a whole-cell Auto grant by one another project's machine leaves out of its set, naming who may decide", async () => {
    const tenant = (await createTestProject(rotoId)).id;
    await seedTierPolicy(tenant, { allows: { production: { write: 'approval' } } });
    const service = await api(owner, 'POST', `${servers()}/${name('rke2')}/services`, {
      name: 'tenant-api',
      projectId: tenant,
    });
    expect(service.status, JSON.stringify(service.body)).toBe(201);
    const res = await api(roto, 'POST', `/api/projects/${tenant}/servers/auto-grants`, {
      environment: 'prod',
      action: 'restart',
      granteeId: rotoId,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(JSON.stringify(res.body)).toContain(`only ${OWNER_NAME} may decide on it`);
  });

  it('refuses a credential grant decided by one outside the set', async () => {
    const asked = await api(member, 'POST', `${servers()}/access-grants`, {
      server: name('rke2'),
      kind: 'root_session',
      scope: { reason: 'inspect the node' },
      expiresAt: new Date(Date.now() + 1800_000).toISOString(),
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const id = (asked.body.grant as { id: string }).id;
    const res = await api(roto, 'POST', `${servers()}/access-grants/${id}/approve`, {});
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain('SERVER_APPROVER_NOT_IN_SET');
  });
});

describe('the set is written through the machine door by a project admin only', () => {
  it('a member cannot; an admin can, each change leaves a history row, and the read shows it', async () => {
    const at = `${servers()}/${name('plain')}`;
    expect((await api(member, 'PATCH', at, { approverIds: [ownerId] })).status).toBe(403);
    const stranger = await createTestUser({ verified: true });
    const out = await api(roto, 'PATCH', at, { approverIds: [stranger.id] });
    expect(out.status).toBe(409);
    expect(JSON.stringify(out.body)).toContain('SERVER_APPROVER_NOT_MEMBER');

    const set = await api(roto, 'PATCH', at, { approverIds: [ownerId, ownerId] });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect((set.body.server as { approvers: { id: string }[] }).approvers.map((a) => a.id)).toEqual(
      [ownerId],
    );
    const cleared = await api(roto, 'PATCH', at, { approverIds: [] });
    expect((cleared.body.server as { approvers: unknown[] }).approvers).toEqual([]);

    const history = await api(owner, 'GET', `${servers()}/commands?server=${name('plain')}`);
    const rows = list(history.body, 'commands').filter((c) => c.action === 'set_approvers');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ actor: { id: rotoId } });
  });

  it('a set of 21 is refused as a contract break', async () => {
    const ids = Array.from({ length: 21 }, () => randomUUID());
    const res = await api(roto, 'PATCH', `${servers()}/${name('plain')}`, { approverIds: ids });
    expect(res.status).toBe(400);
  });
});
