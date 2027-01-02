/**
 * Agent isolation, the core side (ISS-1875, REQ-132 BC-5, BC-6), through the app against real
 * Postgres: host root or wide cluster access comes only as one approved, recorded session of at most
 * an hour, never as a standing certificate for root; a machine that holds one project may declare
 * standing full rights for its agent, and a shared machine cannot, by name.
 *
 * @direct-test-of packages/core/src/servers/access.ts
 * @direct-test-of packages/core/src/servers/access-rules.ts
 * @direct-test-of packages/core/src/servers/grants.ts
 * @direct-test-of packages/core/src/servers/service.ts
 * @direct-test-of packages/core/src/servers/approvers.ts
 * @direct-test-of packages/core/src/servers/read.ts
 * @direct-test-of packages/core/src/servers/machine-standing.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

const HELD_PRODUCTION = { allows: { production: { write: 'approval', configure: 'approval' } } };
const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOZk0yZBOmdzzmPDVsqYDDabcdefghijklmnopqrstu';

let projectId: string;
let otherProjectId: string;
let owner: string;
let member: string;
let memberId: string;
let ownerId: string;
const base = () => `/api/projects/${projectId}/servers`;
const grants = () => `${base()}/access-grants`;

async function declare(server: string, kind: string, extra: Record<string, unknown> = {}) {
  const res = await api(owner, 'POST', base(), {
    name: server,
    approverIds: [ownerId],
    role: 'worker',
    kind,
    ...(kind === 'k8s' ? { mode: 'in_cluster' } : {}),
    environment: 'prod',
    ...extra,
  });
  return res;
}

const history = (server: string, action: string) =>
  rows<{ result: string; before: unknown; after: unknown; actor_id: string; approver_id: string }>(
    sql`SELECT result, before, after, actor_id, approver_id FROM server_commands WHERE server_name = ${server} AND action = ${action}`,
  );

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  const otherUser = await createTestUser({ verified: true });
  projectId = (await createTestProject(ownerUser.id)).id;
  // ISS-2418: a person's own grant waits only where the tier policy holds it, as this one does
  await seedTierPolicy(projectId, HELD_PRODUCTION);
  otherProjectId = (await createTestProject(otherUser.id)).id;
  await addProjectMember(projectId, memberUser.id, 'member');
  owner = await userToken(ownerUser.id);
  ownerId = ownerUser.id;
  member = await userToken(memberUser.id);
  memberId = memberUser.id;
  expect((await declare(name('bastion'), 'host')).status).toBe(201);
  expect((await declare(name('cluster'), 'k8s')).status).toBe(201);
}, 120_000);

describe('host root and wide cluster access are one approved hour, never a standing certificate', () => {
  it('refuses an ssh_cert for root, standing or not, naming root_session', async () => {
    for (const extra of [{}, { standingDays: 5 }]) {
      const res = await api(owner, 'POST', grants(), {
        server: name('bastion'),
        kind: 'ssh_cert',
        scope: { publicKey: `${KEY} me`, principal: 'root' },
        ...extra,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(403);
      expect(JSON.stringify(res.body)).toContain('root_session');
    }
  });

  it('refuses a standing or a longer root session by name', async () => {
    const standing = await api(member, 'POST', grants(), {
      server: name('bastion'),
      kind: 'root_session',
      scope: { reason: 'free the full disk' },
      standingDays: 3,
    });
    expect(JSON.stringify(standing.body)).toContain('never standing or renewed');
    const long = await api(member, 'POST', grants(), {
      server: name('cluster'),
      kind: 'root_session',
      scope: { reason: 'wide kubectl for a drain' },
      expiresAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
    });
    expect(long.status).toBe(422);
    expect(JSON.stringify(long.body)).toContain('at most 60 minutes');
  });

  it('wide kubectl is a root session on the cluster machine, decided and recorded with who, machine, scope and expiry', async () => {
    const asked = await api(member, 'POST', grants(), {
      server: name('cluster'),
      kind: 'root_session',
      scope: { reason: 'wide kubectl for a drain' },
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const grant = asked.body.grant as { id: string; expiresAt: string };
    expect(Date.parse(grant.expiresAt) - Date.now()).toBeLessThanOrEqual(3_600_000);
    const approved = await api(owner, 'POST', `${grants()}/${grant.id}/approve`, {});
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const [row] = await history(name('cluster'), 'grant_access');
    expect(row?.result).toContain(`until ${grant.expiresAt}`);
    expect(row?.result).toContain('wide kubectl for a drain');
    expect(row?.actor_id).toBe(memberId);
    expect(row?.approver_id).toBe(ownerId);
  });

  it('is never Auto', async () => {
    const res = await api(owner, 'POST', `${base()}/auto-grants`, {
      environment: 'prod',
      action: 'root_session',
      granteeId: memberId,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(JSON.stringify(res.body)).toContain('never Auto');
  });
});

describe('a machine of one project declares standing full rights, a shared one cannot', () => {
  it('declares it on a one-project machine, admin only, and leaves a history row', async () => {
    const made = await declare(name('solo'), 'host', { standingFullRights: true });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.server).toMatchObject({ standingFullRights: true });
    const plain = await declare(name('plain'), 'host');
    expect((plain.body.server as { standingFullRights: boolean }).standingFullRights).toBe(false);
    const denied = await api(member, 'PATCH', `${base()}/${name('plain')}`, {
      standingFullRights: true,
    });
    expect(denied.status).toBe(403);
    const set = await api(owner, 'PATCH', `${base()}/${name('plain')}`, {
      standingFullRights: true,
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.server).toMatchObject({ standingFullRights: true });
    const [row] = await history(name('plain'), 'set_standing');
    expect(row?.after).toEqual({ standingFullRights: true });
    expect(row?.before).toEqual({ standingFullRights: false });
  });

  it('refuses it on a machine that carries a second project, naming the machine', async () => {
    await declare(name('shared'), 'host');
    const add = await api(owner, 'POST', `${base()}/${name('shared')}/services`, {
      name: 'theirs',
      projectId: otherProjectId,
    });
    expect(add.status, JSON.stringify(add.body)).toBe(201);
    const res = await api(owner, 'PATCH', `${base()}/${name('shared')}`, {
      standingFullRights: true,
    });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('SERVER_STANDING_SHARED');
    expect(JSON.stringify(res.body)).toContain(name('shared'));
    expect(await history(name('shared'), 'set_standing')).toHaveLength(0);
  });

  it('refuses a second project onto a standing machine until the flag is cleared', async () => {
    const add = () =>
      api(owner, 'POST', `${base()}/${name('plain')}/services`, {
        name: 'theirs',
        projectId: otherProjectId,
      });
    const refused = await add();
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain('SERVER_STANDING_SHARED');
    const cleared = await api(owner, 'PATCH', `${base()}/${name('plain')}`, {
      standingFullRights: false,
    });
    expect(cleared.body.server).toMatchObject({ standingFullRights: false });
    expect((await add()).status).toBe(201);
    const again = await api(owner, 'PATCH', `${base()}/${name('plain')}`, {
      standingFullRights: true,
    });
    expect(JSON.stringify(again.body)).toContain('SERVER_STANDING_SHARED');
    expect(await history(name('plain'), 'set_standing')).toHaveLength(2);
  });
});

describe('a claim tells the agent the flag and how many projects the machine carries (ISS-1877)', () => {
  const claimOf = async (server: string) => {
    const ordered = await api(member, 'POST', `${base()}/commands`, {
      server,
      action: 'status',
      params: { target: 'systemd:nginx.service' },
    });
    expect(ordered.status, JSON.stringify(ordered.body)).toBe(201);
    const id = (ordered.body.command as { id: string }).id;
    return api(member, 'POST', `${base()}/commands/${id}/claim`, {});
  };

  it('says true and one project for a standing one-project machine', async () => {
    const claim = await claimOf(name('solo'));
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    expect(claim.body.machine).toEqual({ standingFullRights: true, projects: 1 });
  });

  it('says false for a machine without the flag, and counts a second project on a shared one', async () => {
    const shared = await claimOf(name('shared'));
    expect(shared.body.machine).toEqual({ standingFullRights: false, projects: 2 });
  });
});
