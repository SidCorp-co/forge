/**
 * Short-lived SSH certificates (ISS-1847, REQ-126 BC-18), through the app against real Postgres: a
 * holder of servers.shell asks for a certificate on one of the project's own machines and it lasts
 * one hour with no approval waiting; a member without the permission, an undeclared machine, another
 * project's machine, a machine kind that takes none, a private key in place of a public one and a
 * longer life are each refused by name. The infra agent claims it and reports the signed certificate
 * (public), core keeps no private key, the issue is a row of the machine's history, and a revoke
 * ends the grant at once while the signed certificate, which cannot be recalled, ends at its expiry.
 *
 * @direct-test-of packages/core/src/servers/access.ts
 * @direct-test-of packages/core/src/servers/access-rules.ts
 * @direct-test-of packages/core/src/servers/routes.ts
 * @direct-test-of packages/core/src/db/schema-servers.ts
 * @direct-test-of packages/contracts/src/permissions.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;

let projectId: string;
let otherProjectId: string;
let owner: string;
let member: string;

const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOZk0yZBOmdzzmPDVsqYDDabcdefghijklmnopqrstu';
const CERT = `ssh-ed25519-cert-v01@openssh.com AAAAIHNzaC1lZDI1NTE5LWNlcnQtdjAxQG9wZW5zc2guY29tAAAA forge-grant`;
const base = () => `/api/projects/${projectId}/servers/access-grants`;
const ask = (token: string, body: Record<string, unknown> = {}) =>
  api(token, 'POST', base(), {
    server: name('bastion'),
    kind: 'ssh_cert',
    scope: { publicKey: `${KEY} laptop`, principal: 'deploy' },
    ...body,
  });

async function declare(project: string, server: string, kind: string) {
  const res = await api(owner, 'POST', `/api/projects/${project}/servers`, {
    name: server,
    role: 'bastion',
    kind,
    ...(kind === 'k8s' ? { mode: 'direct_key' } : {}),
    environment: 'prod',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  projectId = (await createTestProject(ownerUser.id)).id;
  otherProjectId = (await createTestProject(ownerUser.id)).id;
  await addProjectMember(projectId, memberUser.id, 'member');
  owner = await userToken(ownerUser.id);
  member = await userToken(memberUser.id);
  await declare(projectId, name('bastion'), 'host');
  await declare(projectId, name('cluster'), 'k8s');
  await declare(projectId, name('dock'), 'docker');
  await declare(otherProjectId, name('theirs'), 'host');
}, 120_000);

describe('who may ask, and for what, is refused by name', () => {
  it('a member without servers.shell is refused, naming the permission and the project', async () => {
    const res = await ask(member);
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain('SERVER_SHELL_NOT_HELD');
    expect(JSON.stringify(res.body)).toContain('servers.shell');
  });

  it('an undeclared machine, another project machine and a kind that takes no certificate', async () => {
    expect(JSON.stringify((await ask(owner, { server: name('ghost') })).body)).toContain(
      'SERVER_UNKNOWN',
    );
    const theirs = await ask(owner, { server: name('theirs') });
    expect(theirs.status).toBe(403);
    expect(JSON.stringify(theirs.body)).toContain('SERVER_OF_OTHER_PROJECT');
    expect(JSON.stringify((await ask(owner, { server: name('cluster') })).body)).toContain(
      'SERVER_ACCESS_KIND_UNSUPPORTED',
    );
  });

  it('a private key, a malformed key, a missing or pattern login and a life beyond the hour', async () => {
    const scoped = (scope: unknown) => ask(owner, { scope });
    for (const scope of [
      {
        publicKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----',
        principal: 'deploy',
      },
      { publicKey: 'not a key', principal: 'deploy' },
      { publicKey: KEY },
      { publicKey: KEY, principal: 'deploy,root' },
      { publicKey: KEY, principal: 'deploy', extra: 1 },
    ]) {
      const res = await scoped(scope);
      expect(res.status, JSON.stringify(scope)).toBe(403);
      expect(JSON.stringify(res.body)).toContain('SERVER_ACCESS_SCOPE_DENIED');
    }
    const long = await ask(owner, {
      expiresAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
    });
    expect(JSON.stringify(long.body)).toContain('SERVER_ACCESS_EXPIRY_INVALID');
    const noExpiry = await api(owner, 'POST', base(), {
      server: name('dock'),
      kind: 'db_readonly',
      scope: { database: 'hub' },
    });
    expect(JSON.stringify(noExpiry.body)).toContain('SERVER_ACCESS_EXPIRY_INVALID');
  });
});

describe('a certificate lasts one hour, is signed on the host, and shows in the machine history', () => {
  it('runs the whole life: ask, claim, report the certificate, history, no recall, expiry', async () => {
    const asked = await ask(owner);
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const grant = asked.body.grant as {
      id: string;
      state: string;
      expiresAt: string;
      scope: { publicKey: string; principal: string };
      certificate: string | null;
    };
    expect(grant.state).toBe('approved');
    expect(grant.scope).toEqual({ publicKey: KEY, principal: 'deploy' });
    const life = Date.parse(grant.expiresAt) - Date.now();
    expect(life).toBeGreaterThan(59 * 60_000);
    expect(life).toBeLessThanOrEqual(60 * 60_000);
    expect(grant.certificate).toBeNull();

    const one = `${base()}/${grant.id}`;
    const claim = await api(member, 'POST', `${one}/claim`, {});
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    const signature = claim.body.signature as string;

    const priv = await api(member, 'POST', `${one}/report`, {
      signature,
      ok: true,
      handle: `forge-${grant.id}`,
      certificate:
        '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEA\n-----END OPENSSH PRIVATE KEY-----',
      result: 'signed',
    });
    expect(JSON.stringify(priv.body)).toContain('SERVER_ACCESS_REPORT_INVALID');

    // a report is never refused for what it carries (the machine already signed): the text that is
    // no typed shape is withheld, in the certificate's comment and the result alike (round 12)
    const done = await api(member, 'POST', `${one}/report`, {
      signature,
      ok: true,
      handle: `forge-${grant.id}`,
      certificate: `${CERT} cert pw=Fk12Secret987`,
      result: 'issued; temp password Fk12Secret987',
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.grant).toMatchObject({
      state: 'active',
      certificate: `${CERT.replace(' forge-grant', '')} [withheld: ssh_cert grant certificate, unknown shape]`,
      result: '[withheld: ssh_cert grant result, unknown shape]',
      handoffPath: null,
    });
    const served = await api(member, 'GET', base());
    expect(JSON.stringify(served.body)).not.toContain('Fk12Secret987');
    const stored = await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM server_access_grants WHERE id = ${grant.id} AND (result LIKE '%Fk12Secret987%' OR certificate LIKE '%Fk12Secret987%')`,
    );
    expect(stored[0]?.n).toBe('0');

    const history = await rows<{
      action: string;
      state: string;
      result: string;
      actor_id: string | null;
    }>(
      sql`SELECT action, state, result, actor_id FROM server_commands WHERE project_id = ${projectId} AND params->>'grantId' = ${grant.id}`,
    );
    expect(history).toEqual([
      expect.objectContaining({ action: 'grant_access', state: 'succeeded' }),
    ]);
    expect(history[0]?.result).toContain('ssh certificate');
    expect(history[0]?.result).toContain('deploy');
    expect(history[0]?.actor_id).not.toBeNull();

    // the host keeps no certificate: nothing for the agent to drop
    const pending = await api(member, 'GET', `${base()}?drop=pending`);
    expect((pending.body.grants as { id: string }[]).map((g) => g.id)).not.toContain(grant.id);

    const revoke = await api(owner, 'DELETE', one);
    expect(revoke.status, JSON.stringify(revoke.body)).toBe(200);
    const line = await rows<{ result: string }>(
      sql`SELECT result FROM server_commands WHERE project_id = ${projectId} AND action = 'revoke_access' AND params->>'grantId' = ${grant.id}`,
    );
    expect(line[0]?.result).toContain('cannot be recalled');
    const after = await api(member, 'GET', base());
    expect(
      (after.body.grants as { id: string; state: string }[]).find((g) => g.id === grant.id)?.state,
    ).toBe('revoked');
  });

  it('a certificate asked and revoked before the agent signed it is never claimed', async () => {
    const g = (await ask(owner)).body.grant as { id: string };
    const revoked = await api(owner, 'DELETE', `${base()}/${g.id}`);
    expect(revoked.status).toBe(200);
    const claim = await api(member, 'POST', `${base()}/${g.id}/claim`, {});
    expect(JSON.stringify(claim.body)).toContain('SERVER_ACCESS_NOT_READY');
  });
});
