/**
 * The infrastructure command ledger and the approval gate (ISS-1847, REQ-126 BC-4..7, BC-15,
 * BC-23..26), through the app against real Postgres: a read and a dev or stg write run at once and
 * leave a ledger row; the same write on prod waits for the holder of servers.approve; an Auto grant
 * skips the wait for one grantee until it expires or is revoked, and a Deny cell never becomes Auto.
 *
 * @direct-test-of packages/core/src/servers/commands.ts
 * @direct-test-of packages/core/src/servers/grants.ts
 * @direct-test-of packages/core/src/servers/routes.ts
 * @direct-test-of packages/core/src/servers/rules.ts
 * @direct-test-of packages/core/src/servers/signature.ts
 * @direct-test-of packages/core/src/db/schema-servers.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { ROOM_ACCOUNT_GRANT } from '../../src/support/room-grant.js';
import { api, type Body, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;

let projectId: string;
let otherProjectId: string;
let owner: string;
let ownerUserId: string;
let member: string;
let agent: string;
let memberId: string;
let agentId: string;

const list = (body: Body, key: string) => body[key] as Record<string, unknown>[];

async function declare(project: string, server: string, kind: string, environment: string) {
  const res = await api(owner, 'POST', `/api/projects/${project}/servers`, {
    name: server,
    approverIds: [ownerUserId],
    role: 'api',
    kind,
    ...(kind === 'k8s' ? { mode: 'direct_key' } : {}),
    environment,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

// an order with no params names the one target its machine kind takes (ISS-1889: every action takes typed fields)
const targetOf = (server: string) =>
  server.includes('host') ? 'nginx' : server.includes('docker') ? 'web' : 'deployment/api';
const order = (token: string, server: string, action: string, params?: unknown) =>
  api(token, 'POST', `/api/projects/${projectId}/servers/commands`, {
    server,
    action,
    params: params === undefined ? { target: targetOf(server) } : params,
  });

const inOneDay = () => new Date(Date.now() + 86_400_000).toISOString();

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  const agentUser = await createTestUser({ kind: 'agent' });
  const project = await createTestProject(ownerUser.id);
  const other = await createTestProject(ownerUser.id);
  projectId = project.id;
  otherProjectId = other.id;
  await addProjectMember(projectId, memberUser.id, 'member');
  await addProjectMember(projectId, agentUser.id, 'member');
  memberId = memberUser.id;
  agentId = agentUser.id;
  owner = await userToken(ownerUser.id);
  ownerUserId = ownerUser.id;
  member = await userToken(memberUser.id);
  agent = await patToken(agentUser.id, [projectId]);
  await declare(projectId, name('dev-k8s'), 'k8s', 'dev');
  await declare(projectId, name('stg-k8s'), 'k8s', 'stg');
  await declare(projectId, name('prod-k8s'), 'k8s', 'prod');
  await declare(projectId, name('prod-host'), 'host', 'prod');
  await declare(otherProjectId, name('hub-api'), 'k8s', 'prod');
}, 120_000);

describe('reads and dev or stg writes run at once, each with a ledger row (BC-4, BC-5, BC-7)', () => {
  it('a read on prod is approved at once with no approval', async () => {
    const res = await order(member, name('prod-k8s'), 'logs');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.command).toMatchObject({ state: 'approved', mode: 'immediate' });
  });

  it('a dev write is approved at once; the agent claims, runs and reports it, one row', async () => {
    const dev = name('dev-k8s');
    const ordered = await order(member, dev, 'set_command', {
      target: 'deployment/worker',
      command: ['node', 'w.js'],
    });
    expect(ordered.status).toBe(201);
    const command = ordered.body.command as { id: string; state: string; actor: { id: string } };
    expect(command).toMatchObject({ state: 'approved', mode: 'immediate' });
    expect(command.actor.id).toBe(memberId);

    const base = `/api/projects/${projectId}/servers/commands/${command.id}`;
    const claim = await api(member, 'POST', `${base}/claim`, {});
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    const signature = claim.body.signature as string;
    expect(signature).toMatch(/^[0-9a-f]{64}$/);

    const again = await api(member, 'POST', `${base}/claim`, {});
    expect(again.status).toBe(409);
    expect(JSON.stringify(again.body)).toContain('SERVER_COMMAND_NOT_READY');

    const bad = await api(member, 'POST', `${base}/report`, {
      signature: '0'.repeat(64),
      ok: true,
      result: 'done',
    });
    expect(bad.status).toBe(403);
    expect(JSON.stringify(bad.body)).toContain('SERVER_COMMAND_SIGNATURE_MISMATCH');

    const done = await api(member, 'POST', `${base}/report`, {
      signature,
      ok: true,
      before: { command: 'node old.js' },
      after: { command: 'node w.js' },
      result: 'worker command changed; restarts 0',
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.command).toMatchObject({
      state: 'succeeded',
      before: { command: 'node old.js' },
      after: { command: 'node w.js' },
      result: 'worker command changed; restarts 0',
    });

    const history = await api(
      member,
      'GET',
      `/api/projects/${projectId}/servers/commands?server=${dev}`,
    );
    const mine = list(history.body, 'commands').filter((c) => c.id === command.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ server: dev, action: 'set_command', state: 'succeeded' });
    expect(mine[0]?.actor).toMatchObject({ id: memberId });
    expect(mine[0]?.createdAt).toBeTruthy();
  });

  it('a stg write is approved at once', async () => {
    const res = await order(member, name('stg-k8s'), 'restart');
    expect(res.body.command).toMatchObject({ state: 'approved', mode: 'immediate' });
  });
});

describe('a prod write waits for the holder of servers.approve (BC-6)', () => {
  it('waits, cannot be claimed, and runs only after a holder approves', async () => {
    const res = await order(member, name('prod-k8s'), 'set_command', {
      target: 'deployment/worker',
      command: ['node', 'x.js'],
    });
    const id = (res.body.command as { id: string }).id;
    expect(res.body.command).toMatchObject({ state: 'waiting_approval' });
    const base = `/api/projects/${projectId}/servers/commands/${id}`;

    const early = await api(member, 'POST', `${base}/claim`, {});
    expect(early.status).toBe(409);
    expect(JSON.stringify(early.body)).toContain('SERVER_COMMAND_NOT_READY');

    const byMember = await api(member, 'POST', `${base}/approve`, {});
    expect(byMember.status).toBe(403);
    expect(JSON.stringify(byMember.body)).toContain('servers.approve');

    const ok = await api(owner, 'POST', `${base}/approve`, { note: 'checked the diff' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.command).toMatchObject({
      state: 'approved',
      mode: 'approved',
      decisionNote: 'checked the diff',
    });
    expect((ok.body.command as { approver: unknown }).approver).toBeTruthy();

    const twice = await api(owner, 'POST', `${base}/reject`, {});
    expect(twice.status).toBe(409);
    expect(JSON.stringify(twice.body)).toContain('SERVER_COMMAND_NOT_WAITING');
  });

  it('a rejected write never runs', async () => {
    const res = await order(member, name('prod-host'), 'restart');
    const id = (res.body.command as { id: string }).id;
    const base = `/api/projects/${projectId}/servers/commands/${id}`;
    // a credential in the decision note is refused as in the order's own note, and the order stays waiting
    for (const verb of ['approve', 'reject']) {
      const leaky = await api(owner, 'POST', `${base}/${verb}`, {
        note: 'mật khẩu db là Secret123', // i18n-allow: a Vietnamese password note is the plant
      });
      expect(leaky.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(leaky.body)).toContain('SERVER_COMMAND_PARAM_SHAPE');
      expect(JSON.stringify(leaky.body)).toContain('write a reason, not a value');
      expect(JSON.stringify(leaky.body)).toContain('/note');
      expect(JSON.stringify(leaky.body)).not.toContain('Secret123');
    }
    const no = await api(owner, 'POST', `${base}/reject`, { note: 'not now' });
    expect(no.body.command).toMatchObject({ state: 'rejected' });
    expect((await api(owner, 'POST', `${base}/claim`, {})).status).toBe(409);
  });

  it('an agent account never approves its own order', async () => {
    const res = await order(agent, name('prod-host'), 'restart');
    const id = (res.body.command as { id: string }).id;
    await rows(
      sql`UPDATE project_members SET role = 'admin' WHERE user_id = ${agentId} AND project_id = ${projectId}`,
    );
    const self = await api(
      agent,
      'POST',
      `/api/projects/${projectId}/servers/commands/${id}/approve`,
      {},
    );
    expect(self.status, JSON.stringify(self.body)).toBe(403);
    expect(JSON.stringify(self.body)).toContain('SERVER_COMMAND_SELF_APPROVAL');
    await rows(
      sql`UPDATE project_members SET role = 'member' WHERE user_id = ${agentId} AND project_id = ${projectId}`,
    );
  });
});

describe('a command is refused by name', () => {
  it('a machine of another project, an unknown one, an action its kind lacks, a secret in params', async () => {
    const hub = await order(member, name('hub-api'), 'status');
    expect(hub.status).toBe(403);
    expect(JSON.stringify(hub.body)).toContain('SERVER_OF_OTHER_PROJECT');
    const unknown = await order(member, 'nope-nothing', 'status');
    expect(JSON.stringify(unknown.body)).toContain('SERVER_UNKNOWN');
    const host = await order(member, name('prod-host'), 'set_command');
    expect(JSON.stringify(host.body)).toContain('SERVER_ACTION_UNSUPPORTED');
    const secret = await order(member, name('dev-k8s'), 'set_env', { DB_PASSWORD: 'hunter2' });
    expect(secret.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(secret.body)).toContain('SERVER_COMMAND_PARAM_SHAPE');
    const stored = await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM server_commands WHERE params::text LIKE '%hunter2%'`,
    );
    expect(stored[0]?.n).toBe('0');
    const valued = await order(member, name('dev-k8s'), 'set_env', {
      target: 'deployment/api',
      env: { DATABASE_URL: 'postgres://app:pw-from-prod@db:5432/app' },
    });
    expect(valued.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(valued.body)).toContain('SERVER_COMMAND_PARAM_SHAPE');
    expect(JSON.stringify(valued.body)).toContain('/params/env/DATABASE_URL');
    expect(JSON.stringify(valued.body)).toContain('k8s set_env');
    const keptPw = await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM server_commands WHERE params::text LIKE '%pw-from-prod%'`,
    );
    expect(keptPw[0]?.n).toBe('0');
  });
});

describe('a deploy version is checked when the order is placed (ISS-1847)', () => {
  it('refuses a malformed tag by name and writes nothing; a valid tag or none is ordered', async () => {
    const server = name('dev-docker');
    await declare(projectId, server, 'docker', 'dev');
    const before = await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM server_commands WHERE server_name = ${server}`,
    );
    for (const version of ['latest', 'a b', '.x', 'a'.repeat(129)]) {
      const bad = await order(member, server, 'deploy', { target: 'web', version });
      expect(bad.status, version).toBe(422);
      expect(JSON.stringify(bad.body)).toContain('SERVER_COMMAND_VERSION_INVALID');
    }
    const after = await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM server_commands WHERE server_name = ${server}`,
    );
    expect(after[0]?.n).toBe(before[0]?.n);
    expect(
      (await order(member, server, 'deploy', { target: 'web', version: 'v1.4.2' })).status,
    ).toBe(201);
    expect(
      (await order(member, server, 'deploy', { target: 'web', version: '2024-12-01.3' })).status,
    ).toBe(201);
    expect((await order(member, server, 'deploy', { target: 'web' })).status).toBe(201);
  });
});

describe('an Auto grant (BC-23, BC-24, BC-25, BC-26)', () => {
  const grant = (body: Record<string, unknown>, token = owner) =>
    api(token, 'POST', `/api/projects/${projectId}/servers/auto-grants`, body);

  it('only a holder of servers.approve grants, for a future time within the cap', async () => {
    const body = {
      environment: 'prod',
      action: 'restart',
      granteeId: memberId,
      expiresAt: inOneDay(),
    };
    expect((await grant(body, member)).status).toBe(403);
    const past = await grant({ ...body, expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(JSON.stringify(past.body)).toContain('SERVER_AUTO_EXPIRY_INVALID');
    const far = await grant({
      ...body,
      expiresAt: new Date(Date.now() + 200 * 86_400_000).toISOString(),
    });
    expect(JSON.stringify(far.body)).toContain('SERVER_AUTO_EXPIRY_INVALID');
    const stranger = await grant({ ...body, granteeId: (await createTestUser()).id });
    expect(JSON.stringify(stranger.body)).toContain('SERVER_AUTO_GRANTEE_NOT_MEMBER');
  });

  it('a dev cell has nothing to wait on, so it cannot be Auto', async () => {
    const res = await grant({
      environment: 'dev',
      action: 'restart',
      granteeId: memberId,
      expiresAt: inOneDay(),
    });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('SERVER_AUTO_NOT_WAITING');
  });

  it("another project's machine and an undeclared cell are Deny cells that never become Auto (BC-26)", async () => {
    const hub = await grant({
      environment: 'prod',
      action: 'restart',
      granteeId: memberId,
      expiresAt: inOneDay(),
      server: name('hub-api'),
    });
    expect(hub.status).toBe(403);
    expect(JSON.stringify(hub.body)).toContain('SERVER_AUTO_CELL_DENIED');
    expect(JSON.stringify(hub.body)).toContain(name('hub-api'));
    const undeclared = await grant({
      environment: 'prod',
      action: 'set_env',
      granteeId: memberId,
      expiresAt: inOneDay(),
      server: name('prod-host'),
    });
    expect(JSON.stringify(undeclared.body)).toContain('SERVER_AUTO_CELL_DENIED');
    const none = await api(owner, 'GET', `/api/projects/${projectId}/servers/auto-grants`);
    expect(list(none.body, 'grants')).toHaveLength(0);
  });

  it('skips the approval for its grantee only, keeps the full ledger row, is listed, and stops at revoke', async () => {
    const prod = name('prod-k8s');
    const made = await grant({
      environment: 'prod',
      action: 'restart',
      granteeId: agentId,
      expiresAt: inOneDay(),
      server: prod,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const grantId = (made.body.grant as { id: string }).id;

    const other = await order(member, prod, 'restart');
    expect(other.body.command).toMatchObject({ state: 'waiting_approval' });

    const auto = await order(agent, prod, 'restart');
    const command = auto.body.command as { id: string; grantId: string };
    expect(auto.body.command).toMatchObject({ state: 'approved', mode: 'auto' });
    expect(command.grantId).toBe(grantId);

    const base = `/api/projects/${projectId}/servers/commands/${command.id}`;
    const claim = await api(agent, 'POST', `${base}/claim`, {});
    const signature = claim.body.signature as string;
    const done = await api(agent, 'POST', `${base}/report`, {
      signature,
      ok: true,
      before: { replicas: 2 },
      after: { replicas: 2 },
      result: 'restarted',
    });
    expect(done.body.command).toMatchObject({
      mode: 'auto',
      state: 'succeeded',
      before: { replicas: 2 },
      result: 'restarted',
    });

    const active = await api(owner, 'GET', `/api/projects/${projectId}/servers/auto-grants`);
    expect(list(active.body, 'grants').map((g) => g.id)).toContain(grantId);

    // a command ordered under the grant is stopped at its claim once the grant is revoked
    const queued = await order(agent, prod, 'restart');
    const queuedId = (queued.body.command as { id: string }).id;
    expect(queued.body.command).toMatchObject({ mode: 'auto', state: 'approved' });
    const revoked = await api(
      owner,
      'DELETE',
      `/api/projects/${projectId}/servers/auto-grants/${grantId}`,
    );
    expect(revoked.status).toBe(200);
    expect(revoked.body.grant).toMatchObject({ state: 'revoked' });
    const late = await api(
      agent,
      'POST',
      `/api/projects/${projectId}/servers/commands/${queuedId}/claim`,
      {},
    );
    expect(late.status).toBe(409);
    expect(JSON.stringify(late.body)).toContain('SERVER_COMMAND_GRANT_ENDED');

    const after = await order(agent, prod, 'restart');
    expect(after.body.command).toMatchObject({ state: 'waiting_approval' });
    const gone = await api(owner, 'GET', `/api/projects/${projectId}/servers/auto-grants`);
    expect(list(gone.body, 'grants').map((g) => g.id)).not.toContain(grantId);
    const all = await api(owner, 'GET', `/api/projects/${projectId}/servers/auto-grants?all=true`);
    expect(list(all.body, 'grants').find((g) => g.id === grantId)).toMatchObject({
      state: 'revoked',
    });
  });

  it('an expired grant returns the cell to Waiting-approval by itself', async () => {
    const prod = name('prod-host');
    const made = await grant({
      environment: 'prod',
      action: 'restart',
      granteeId: agentId,
      expiresAt: inOneDay(),
      server: prod,
    });
    const id = (made.body.grant as { id: string }).id;
    await rows(
      sql`UPDATE server_auto_grants SET expires_at = now() - interval '1 minute' WHERE id = ${id}`,
    );
    const res = await order(agent, prod, 'restart');
    expect(res.body.command).toMatchObject({ state: 'waiting_approval' });
    const active = await api(owner, 'GET', `/api/projects/${projectId}/servers/auto-grants`);
    expect(list(active.body, 'grants').map((g) => g.id)).not.toContain(id);
  });
});

describe('a claim the agent never reports is closed failed after the lease (ISS-1847 debt)', () => {
  it('leaves a fresh claim running, and closes a lapsed one failed with the reason, so its late report is refused', async () => {
    const ordered = await order(member, name('dev-k8s'), 'restart', {
      target: 'deployment/worker',
    });
    const id = (ordered.body.command as { id: string }).id;
    const base = `/api/projects/${projectId}/servers/commands/${id}`;
    const claim = await api(member, 'POST', `${base}/claim`, {});
    expect(claim.status, JSON.stringify(claim.body)).toBe(200);
    const stateOf = async () => {
      const all = await api(member, 'GET', `/api/projects/${projectId}/servers/commands?limit=200`);
      return list(all.body, 'commands').find((c) => c.id === id);
    };
    expect(await stateOf()).toMatchObject({ state: 'running' });

    await rows(
      sql`UPDATE server_commands SET claimed_at = now() - interval '31 minutes' WHERE id = ${id}`,
    );
    const closed = await stateOf();
    expect(closed).toMatchObject({ state: 'failed' });
    expect(String(closed?.result)).toContain('did not report within 30 minutes');
    expect(closed?.finishedAt).toBeTruthy();

    const late = await api(member, 'POST', `${base}/report`, {
      signature: claim.body.signature,
      ok: true,
      result: 'done',
    });
    expect(late.status).toBe(409);
    expect(JSON.stringify(late.body)).toContain('SERVER_COMMAND_NOT_RUNNING');
  });
});

describe('who may command, read and approve', () => {
  it('a viewer reads the catalogue and the history but orders nothing', async () => {
    const viewer = await createTestUser({ verified: true });
    await addProjectMember(projectId, viewer.id, 'viewer');
    const token = await userToken(viewer.id);
    expect((await api(token, 'GET', `/api/projects/${projectId}/servers`)).status).toBe(200);
    expect((await api(token, 'GET', `/api/projects/${projectId}/servers/commands`)).status).toBe(
      200,
    );
    const res = await order(token, name('dev-k8s'), 'restart');
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain('servers.command');
  });

  it("a room agent's account reads and commands its project's servers and never approves", () => {
    expect(ROOM_ACCOUNT_GRANT).toContain('servers.read');
    expect(ROOM_ACCOUNT_GRANT).toContain('servers.command');
    expect(ROOM_ACCOUNT_GRANT).not.toContain('servers.approve');
    expect(ROOM_ACCOUNT_GRANT).not.toContain('project.write');
  });
});

describe('an approved order no agent claims is closed failed, not left approved (ISS-1847 c4)', () => {
  it('stays approved while fresh and reads failed with the reason after ten minutes', async () => {
    const ordered = await order(member, name('dev-k8s'), 'status', { target: 'deployment/worker' });
    const id = (ordered.body.command as { id: string }).id;
    const stateOf = async () => {
      const all = await api(member, 'GET', `/api/projects/${projectId}/servers/commands?limit=200`);
      return list(all.body, 'commands').find((c) => c.id === id);
    };
    expect(await stateOf()).toMatchObject({ state: 'approved' });
    await rows(
      sql`UPDATE server_commands SET decided_at = now() - interval '11 minutes' WHERE id = ${id}`,
    );
    const closed = await stateOf();
    expect(closed).toMatchObject({ state: 'failed' });
    expect(String(closed?.result)).toContain('no infra agent claimed');
  });
});

describe('an order on a machine no infra agent holds is refused at once (FB-1539)', () => {
  it('refuses it naming the machine and its project, writes nothing, and takes it once an agent passes', async () => {
    const srv = name('srv04-host');
    await declare(projectId, srv, 'host', 'prod');
    await rows(sql`UPDATE servers SET created_at = now() - interval '2 days' WHERE name = ${srv}`);
    const machine = async () => {
      const read = await api(member, 'GET', `/api/projects/${projectId}/servers`);
      return list(read.body, 'servers').find((s) => s.name === srv);
    };
    expect(await machine()).toMatchObject({ agentSeenAt: null, agentHeld: false });

    const refused = await order(member, srv, 'logs');
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(refused.body.code).toBe('SERVER_NO_INFRA_AGENT');
    const said = JSON.stringify(refused.body);
    expect(said).toContain(srv);
    expect(said).toMatch(/no agent has ever passed/);
    expect(said).toMatch(/responsible project test-/);
    const [written] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM server_commands WHERE server_name = ${srv} AND action = 'logs'`,
    );
    expect(written?.n).toBe(0);

    await rows(sql`UPDATE servers SET agent_seen_at = now() - interval '2 hours' WHERE name = ${srv}`);
    const stale = await order(member, srv, 'logs');
    expect(stale.body.code).toBe('SERVER_NO_INFRA_AGENT');
    expect(JSON.stringify(stale.body)).toMatch(/last pass was at/);

    const pass = await api(agent, 'GET', `/api/projects/${projectId}/servers/commands?state=approved&limit=100`);
    expect(pass.status, JSON.stringify(pass.body)).toBe(200);
    expect(await machine()).toMatchObject({ agentHeld: true });
    const taken = await order(member, srv, 'logs');
    expect(taken.status, JSON.stringify(taken.body)).toBe(201);
    expect(taken.body.command).toMatchObject({ state: 'approved' });
  });
});
