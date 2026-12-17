/**
 * Scoped access grants (ISS-1847, REQ-126 BC-27, BC-28), through the app against real Postgres: a
 * member asks for a read-only database account or an app token, only a holder of servers.approve
 * decides, the infra agent claims and reports a handle and a host path (never a credential), an
 * out-of-scope request is refused by name, and the issue and the revoke are rows of the history.
 *
 * @direct-test-of packages/core/src/servers/access.ts
 * @direct-test-of packages/core/src/servers/access-rules.ts
 * @direct-test-of packages/core/src/servers/routes.ts
 * @direct-test-of packages/core/src/db/schema-servers.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;

let projectId: string;
let otherProjectId: string;
let owner: string;
let member: string;
let agent: string;
let agentId: string;

const inOneDay = () => new Date(Date.now() + 86_400_000).toISOString();
const base = () => `/api/projects/${projectId}/servers/access-grants`;
const ask = (token: string, body: Record<string, unknown>) => api(token, 'POST', base(), body);
const dbBody = (over: Record<string, unknown> = {}) => ({
  server: name('prod-docker'),
  kind: 'db_readonly',
  scope: { database: 'hub' },
  expiresAt: inOneDay(),
  ...over,
});

async function declare(project: string, server: string, kind: string, environment: string) {
  const res = await api(owner, 'POST', `/api/projects/${project}/servers`, {
    name: server,
    role: 'db',
    kind,
    environment,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  const agentUser = await createTestUser({ kind: 'agent' });
  projectId = (await createTestProject(ownerUser.id)).id;
  otherProjectId = (await createTestProject(ownerUser.id)).id;
  await addProjectMember(projectId, memberUser.id, 'member');
  await addProjectMember(projectId, agentUser.id, 'member');
  agentId = agentUser.id;
  owner = await userToken(ownerUser.id);
  member = await userToken(memberUser.id);
  agent = await patToken(agentUser.id, [projectId]);
  await declare(projectId, name('prod-docker'), 'docker', 'prod');
  await declare(projectId, name('prod-coolify'), 'coolify', 'prod');
  await declare(otherProjectId, name('hub-docker'), 'docker', 'prod');
}, 120_000);

describe('an out-of-scope request is refused by name', () => {
  it('a machine of another project, an unknown one, and a kind the machine cannot mint', async () => {
    const other = await ask(member, dbBody({ server: name('hub-docker') }));
    expect(other.status).toBe(403);
    expect(JSON.stringify(other.body)).toContain('SERVER_OF_OTHER_PROJECT');
    expect(JSON.stringify((await ask(member, dbBody({ server: 'nope-nothing' }))).body)).toContain(
      'SERVER_UNKNOWN',
    );
    const wrong = await ask(member, dbBody({ server: name('prod-coolify') }));
    expect(JSON.stringify(wrong.body)).toContain('SERVER_ACCESS_KIND_UNSUPPORTED');
  });

  it('a scope beyond one database, beyond deploy and logs, or an expiry out of range', async () => {
    for (const scope of [
      { database: 'hub', extra: 1 },
      { database: '*' },
      { database: ['a', 'b'] },
      {},
    ]) {
      const res = await ask(member, dbBody({ scope }));
      expect(res.status, JSON.stringify(scope)).toBe(403);
      expect(JSON.stringify(res.body)).toContain('SERVER_ACCESS_SCOPE_DENIED');
    }
    const app = (scope: unknown) =>
      ask(member, {
        server: name('prod-coolify'),
        kind: 'app_token',
        scope,
        expiresAt: inOneDay(),
      });
    const beyond = await app({ apps: ['web'], operations: ['deploy', 'delete'] });
    expect(JSON.stringify(beyond.body)).toContain('SERVER_ACCESS_SCOPE_DENIED');
    expect(JSON.stringify(beyond.body)).toContain('delete');
    expect(JSON.stringify((await app({ apps: [] })).body)).toContain('SERVER_ACCESS_SCOPE_DENIED');
    expect(JSON.stringify((await app({ apps: ['web'], teamId: 1 })).body)).toContain('teamId');
    const far = await ask(
      member,
      dbBody({ expiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString() }),
    );
    expect(JSON.stringify(far.body)).toContain('SERVER_ACCESS_EXPIRY_INVALID');
    const past = await ask(
      member,
      dbBody({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
    );
    expect(JSON.stringify(past.body)).toContain('SERVER_ACCESS_EXPIRY_INVALID');
  });
});

describe('a machine of several services takes the access request for one named service (BC-18, BC-27, BC-28)', () => {
  const rootBody = (over: Record<string, unknown> = {}) => ({
    server: name('multi'),
    kind: 'root_session',
    scope: { reason: 'free the full disk' },
    ...over,
  });
  it('refuses without a service, accepts the named one, and refuses an unknown or another project’s by name', async () => {
    await declare(projectId, name('multi'), 'docker', 'prod');
    const add = (svc: string, project: string) =>
      api(owner, 'POST', `/api/projects/${projectId}/servers/${name('multi')}/services`, {
        name: svc,
        projectId: project,
      });
    expect((await add('adminhub-api', projectId)).status).toBe(201);
    expect((await add('theirs', otherProjectId)).status).toBe(201);

    const bare = await ask(member, rootBody());
    expect(JSON.stringify(bare.body)).toContain('SERVER_SERVICE_REQUIRED');
    const named = await ask(member, rootBody({ service: 'adminhub-api' }));
    expect(named.status, JSON.stringify(named.body)).toBe(201);
    expect(JSON.stringify((await ask(member, rootBody({ service: 'nope' }))).body)).toContain(
      'SERVER_SERVICE_UNKNOWN',
    );
    expect(JSON.stringify((await ask(member, rootBody({ service: 'theirs' }))).body)).toContain(
      'SERVER_SERVICE_OF_OTHER_PROJECT',
    );
  });
});

describe('an app_token names only apps that are services of its own project on that machine (BC-28)', () => {
  it('refuses another project’s service and an unknown app by name, accepts its own', async () => {
    const machine = name('apps-coolify');
    await declare(projectId, machine, 'coolify', 'prod');
    const add = (svc: string, project: string) =>
      api(owner, 'POST', `/api/projects/${projectId}/servers/${machine}/services`, {
        name: svc,
        projectId: project,
      });
    expect((await add('sidcorp-mail', projectId)).status).toBe(201);
    expect((await add('sidpeak-live-backend', otherProjectId)).status).toBe(201);
    const app = (apps: string[]) =>
      ask(member, {
        server: machine,
        service: 'sidcorp-mail',
        kind: 'app_token',
        scope: { apps },
        expiresAt: inOneDay(),
      });

    const theirs = await app(['sidpeak-live-backend']);
    expect(theirs.status, JSON.stringify(theirs.body)).toBe(403);
    const text = JSON.stringify(theirs.body);
    expect(text).toContain('SERVER_ACCESS_APP_OF_OTHER_PROJECT');
    expect(text).toContain('sidpeak-live-backend');
    expect(text).toContain(machine);
    const mixed = await app(['sidcorp-mail', 'sidpeak-live-backend']);
    expect(JSON.stringify(mixed.body)).toContain('SERVER_ACCESS_APP_OF_OTHER_PROJECT');
    const unknown = await app(['no-such-app']);
    expect(JSON.stringify(unknown.body)).toContain('SERVER_ACCESS_APP_UNKNOWN');
    expect(JSON.stringify(unknown.body)).toContain(machine);
    const own = await app(['sidcorp-mail']);
    expect(own.status, JSON.stringify(own.body)).toBe(201);
  });
});

describe('a grant claim the agent never reports is closed failed after the lease (ISS-1847 debt)', () => {
  it('closes a lapsed issuing grant failed with the reason and leaves the history line a failed issue leaves', async () => {
    const asked = await ask(member, dbBody());
    const grant = asked.body.grant as { id: string };
    const one = `${base()}/${grant.id}`;
    expect((await api(owner, 'POST', `${one}/approve`, {})).status).toBe(200);
    const claim = await api(member, 'POST', `${one}/claim`, {});
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    const read = async () => {
      const all = await api(member, 'GET', base());
      return (all.body.grants as Record<string, unknown>[]).find((g) => g.id === grant.id);
    };
    expect(await read()).toMatchObject({ state: 'issuing' });

    await rows(
      sql`UPDATE server_access_grants SET claimed_at = now() - interval '31 minutes' WHERE id = ${grant.id}`,
    );
    const closed = await read();
    expect(closed).toMatchObject({ state: 'failed' });
    expect(String(closed?.result)).toContain('did not report within 30 minutes');
    const ledger = await rows(
      sql`SELECT state FROM server_commands WHERE action = 'grant_access' AND params->>'grantId' = ${grant.id}`,
    );
    expect(ledger.map((r) => (r as { state: string }).state)).toEqual(['failed']);

    const late = await api(member, 'POST', `${one}/report`, {
      signature: claim.body.signature,
      ok: true,
      handle: 'forge_ro_deadbeef',
      handoffPath: '/var/lib/forge-infra/handoff/x',
      result: 'minted',
    });
    expect(late.status).toBe(409);
  });
});

describe('a grant waits for servers.approve, is claimed once, and reports a handle only', () => {
  it('runs the whole life: ask, approve, claim, report, history, revoke, drop', async () => {
    const asked = await ask(member, dbBody());
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const grant = asked.body.grant as { id: string; state: string };
    expect(grant.state).toBe('waiting_approval');
    const one = `${base()}/${grant.id}`;

    expect((await api(member, 'POST', `${one}/claim`, {})).status).toBe(409);
    const byMember = await api(member, 'POST', `${one}/approve`, {});
    expect(byMember.status).toBe(403);
    expect(JSON.stringify(byMember.body)).toContain('servers.approve');

    expect((await api(owner, 'POST', `${one}/approve`, { note: 'ok for the audit' })).status).toBe(
      200,
    );
    const claim = await api(member, 'POST', `${one}/claim`, {});
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    const signature = claim.body.signature as string;
    expect((await api(member, 'POST', `${one}/claim`, {})).status).toBe(409);

    const forged = await api(member, 'POST', `${one}/report`, {
      signature: '0'.repeat(64),
      ok: true,
      handle: 'forge_ro_0a1b2c3d',
      handoffPath: '/var/lib/forge-infra/handoff/forge_ro_0a1b2c3d.env',
      result: 'minted',
    });
    expect(JSON.stringify(forged.body)).toContain('SERVER_ACCESS_SIGNATURE_MISMATCH');

    for (const leak of [
      'connect with postgres://forge_ro:hunter2secret@10.0.0.5:5432/hub',
      'PGPASSWORD=hunter2secret',
    ]) {
      const bad = await api(member, 'POST', `${one}/report`, {
        signature,
        ok: true,
        handle: 'forge_ro_0a1b2c3d',
        handoffPath: '/var/lib/forge-infra/handoff/forge_ro_0a1b2c3d.env',
        result: leak,
      });
      expect(JSON.stringify(bad.body)).toContain('SERVER_ACCESS_REPORT_SECRET');
    }
    const shapeless = await api(member, 'POST', `${one}/report`, {
      signature,
      ok: true,
      handle: 'postgres://u:p@h/db',
      handoffPath: 'relative',
      result: 'minted',
    });
    expect(shapeless.status).toBeGreaterThanOrEqual(400);

    const done = await api(member, 'POST', `${one}/report`, {
      signature,
      ok: true,
      handle: 'forge_ro_0a1b2c3d',
      handoffPath: '/var/lib/forge-infra/handoff/forge_ro_0a1b2c3d.env',
      result: 'read-only role forge_ro_0a1b2c3d on hub',
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.grant).toMatchObject({
      state: 'active',
      handle: 'forge_ro_0a1b2c3d',
      scope: { database: 'hub' },
    });
    expect(JSON.stringify(done.body)).not.toContain('hunter2');

    const stored = await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM server_access_grants WHERE id = ${grant.id} AND (result LIKE '%hunter2%' OR handle LIKE '%://%')`,
    );
    expect(stored[0]?.n).toBe('0');

    const issued = await rows<{ action: string; state: string; result: string }>(
      sql`SELECT action, state, result FROM server_commands WHERE project_id = ${projectId} AND params->>'grantId' = ${grant.id}`,
    );
    expect(issued).toEqual([
      expect.objectContaining({ action: 'grant_access', state: 'succeeded' }),
    ]);

    const pending = (q: string) => api(member, 'GET', `${base()}${q}`);
    const before = await pending('?drop=pending');
    expect(
      (before.body.grants as unknown[]).filter((g) => (g as { id: string }).id === grant.id),
    ).toHaveLength(0);

    expect((await api(member, 'DELETE', one)).status).toBe(403);
    const revoked = await api(owner, 'DELETE', one);
    expect(revoked.body.grant).toMatchObject({ state: 'revoked' });
    const ledger = await rows<{ action: string }>(
      sql`SELECT action FROM server_commands WHERE project_id = ${projectId} AND params->>'grantId' = ${grant.id} ORDER BY created_at`,
    );
    expect(ledger.map((r) => r.action)).toEqual(['grant_access', 'revoke_access']);

    const ended = await pending('?drop=pending');
    expect((ended.body.grants as { id: string }[]).map((g) => g.id)).toContain(grant.id);
    const dropped = await api(member, 'POST', `${one}/dropped`, {
      ok: true,
      result: 'dropped role',
    });
    expect((dropped.body.grant as { droppedAt: string }).droppedAt).toBeTruthy();
    const after = await pending('?drop=pending');
    expect((after.body.grants as { id: string }[]).map((g) => g.id)).not.toContain(grant.id);

    const history = await api(
      member,
      'GET',
      `/api/projects/${projectId}/servers/commands?server=${name('prod-docker')}`,
    );
    const actions = (history.body.commands as { action: string }[]).map((c) => c.action);
    expect(actions).toEqual(expect.arrayContaining(['grant_access', 'revoke_access']));
  });

  it('a revoked or expired grant is not claimed, and a live one cannot be dropped', async () => {
    const a = (await ask(member, dbBody())).body.grant as { id: string };
    await api(owner, 'POST', `${base()}/${a.id}/approve`, {});
    await api(owner, 'DELETE', `${base()}/${a.id}`);
    const revoked = await api(member, 'POST', `${base()}/${a.id}/claim`, {});
    expect(revoked.status).toBe(409);
    expect(JSON.stringify(revoked.body)).toContain('SERVER_ACCESS_NOT_READY');

    const b = (await ask(member, dbBody())).body.grant as { id: string };
    await api(owner, 'POST', `${base()}/${b.id}/approve`, {});
    await rows(
      sql`UPDATE server_access_grants SET expires_at = now() - interval '1 minute' WHERE id = ${b.id}`,
    );
    expect(
      JSON.stringify((await api(member, 'POST', `${base()}/${b.id}/claim`, {})).body),
    ).toContain('SERVER_ACCESS_NOT_READY');

    const c = (await ask(member, dbBody())).body.grant as { id: string };
    const early = await api(member, 'POST', `${base()}/${c.id}/dropped`, { ok: true, result: 'x' });
    expect(JSON.stringify(early.body)).toContain('SERVER_ACCESS_NOT_DROPPABLE');
  });

  it('an agent account never approves its own credential', async () => {
    const g = (await ask(agent, dbBody())).body.grant as { id: string };
    await rows(
      sql`UPDATE project_members SET role = 'admin' WHERE user_id = ${agentId} AND project_id = ${projectId}`,
    );
    const self = await api(agent, 'POST', `${base()}/${g.id}/approve`, {});
    expect(self.status, JSON.stringify(self.body)).toBe(403);
    expect(JSON.stringify(self.body)).toContain('SERVER_ACCESS_SELF_APPROVAL');
    await rows(
      sql`UPDATE project_members SET role = 'member' WHERE user_id = ${agentId} AND project_id = ${projectId}`,
    );
  });

  it('a rejected grant never runs, and the command door refuses the ledger-only actions', async () => {
    const g = (await ask(member, dbBody())).body.grant as { id: string };
    const no = await api(owner, 'POST', `${base()}/${g.id}/reject`, { note: 'not now' });
    expect(no.body.grant).toMatchObject({ state: 'rejected' });
    expect((await api(member, 'POST', `${base()}/${g.id}/claim`, {})).status).toBe(409);
    const forged = await api(member, 'POST', `/api/projects/${projectId}/servers/commands`, {
      server: name('prod-docker'),
      action: 'grant_access',
    });
    expect(forged.status).toBeGreaterThanOrEqual(400);
  });
});
