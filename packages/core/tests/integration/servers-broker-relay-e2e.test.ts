/**
 * The broker relay (ISS-1960 under ISS-1847, REQ-126 BC-28), through the app against real Postgres: a
 * project master holding an active app_token grant deploys and reads the logs of its named app
 * THROUGH core as itself; core refuses by name before anything is queued (another app, an
 * undeclared app, a verb outside the grant's operations, a revoked grant, another account); the
 * infra agent is a stub that lists, claims and reports the queued command; no credential exists in
 * any response or row.
 *
 * @direct-test-of packages/core/src/servers/broker-relay.ts
 * @direct-test-of packages/core/src/servers/broker-routes.ts
 * @direct-test-of packages/core/src/servers/commands.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { relayBrokerCall } from '../../src/servers/broker-relay.js';
import { api, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const machine = `broker-coolify-${tag}`;
const APP = `webmail-${tag}`;
const SIBLING = `sibling-${tag}`;
const THEIRS = `theirs-${tag}`;

let projectId: string;
let otherProjectId: string;
let owner: string;
let master: string;
let stranger: string;
let agent: string;
let masterId: string;

const NOTE =
  'approved on sight under the owner delegation, deploy and logs of this app only, ISS-1960';
const inOneDay = () => new Date(Date.now() + 86_400_000).toISOString();
const grants = () => `/api/projects/${projectId}/servers/access-grants`;
const commands = () => `/api/projects/${projectId}/servers/commands`;
const deploy = (token: string, app: string, grantId: string) =>
  api(token, 'POST', `/api/projects/${projectId}/servers/broker/${app}/deploy`, { grantId });
const logs = (token: string, app: string, grantId: string, tail = '') =>
  api(
    token,
    'GET',
    `/api/projects/${projectId}/servers/broker/${app}/logs?grantId=${grantId}${tail}`,
  );
const queued = async () =>
  (
    await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM server_commands WHERE project_id = ${projectId} AND action IN ('broker_deploy', 'broker_logs')`,
    )
  )[0]?.n;

/** The infra agent: lists the approved broker commands, claims each and reports `reply`'s answer. */
async function agentTick(
  reply: (c: { action: string; params: Record<string, unknown> }) => string,
) {
  const listed = await api(agent, 'GET', `${commands()}?state=approved&limit=100`);
  for (const c of listed.body.commands as {
    id: string;
    action: string;
    params: Record<string, unknown>;
  }[]) {
    if (!c.action.startsWith('broker_')) continue;
    const claim = await api(agent, 'POST', `${commands()}/${c.id}/claim`, {});
    if (claim.status !== 200) continue;
    await api(agent, 'POST', `${commands()}/${c.id}/report`, {
      signature: claim.body.signature,
      ok: true,
      result: reply(claim.body.command as { action: string; params: Record<string, unknown> }),
    });
  }
}

/** Runs the agent beside a pending relayed call until the call answers. */
async function withAgent<T>(
  pending: Promise<T>,
  reply: (c: { action: string; params: Record<string, unknown> }) => string,
): Promise<T> {
  let done = false;
  const settled = pending.then((r) => {
    done = true;
    return r;
  });
  for (let i = 0; i < 120 && !done; i++) {
    await agentTick(reply);
    if (!done) await new Promise((r) => setTimeout(r, 150));
  }
  return settled;
}

/** An app_token grant asked by the master, approved by the owner, issued by the agent. */
async function issued(apps: string[], operations?: string[]) {
  const asked = await api(master, 'POST', grants(), {
    server: machine,
    service: apps[0],
    kind: 'app_token',
    scope: operations ? { apps, operations } : { apps },
    expiresAt: inOneDay(),
  });
  expect(asked.status, JSON.stringify(asked.body)).toBe(201);
  const id = (asked.body.grant as { id: string }).id;
  expect((await api(owner, 'POST', `${grants()}/${id}/approve`, { note: NOTE })).status).toBe(200);
  const claim = await api(agent, 'POST', `${grants()}/${id}/claim`, {});
  expect(claim.status, JSON.stringify(claim.body)).toBe(200);
  const done = await api(agent, 'POST', `${grants()}/${id}/report`, {
    signature: claim.body.signature,
    ok: true,
    handle: `forge_at_${randomUUID().replace(/-/g, '').slice(0, 16).replace(/[g-z]/g, 'a')}`,
    result: `deploy broker access for ${apps.join(', ')}, nothing is handed over on the host`,
  });
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return id;
}

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const masterUser = await createTestUser({ verified: true });
  const strangerUser = await createTestUser({ verified: true });
  const agentUser = await createTestUser({ kind: 'agent' });
  projectId = (await createTestProject(ownerUser.id)).id;
  otherProjectId = (await createTestProject(ownerUser.id)).id;
  for (const u of [masterUser, strangerUser, agentUser])
    await addProjectMember(projectId, u.id, 'member');
  masterId = masterUser.id;
  owner = await userToken(ownerUser.id);
  master = await userToken(masterUser.id);
  stranger = await userToken(strangerUser.id);
  agent = await patToken(agentUser.id, [projectId]);
  const declared = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: machine,
    role: 'apps',
    kind: 'coolify',
    environment: 'prod',
  });
  expect(declared.status, JSON.stringify(declared.body)).toBe(201);
  for (const [svc, project] of [
    [APP, projectId],
    [SIBLING, projectId],
    [THEIRS, otherProjectId],
  ] as const) {
    const res = await api(owner, 'POST', `/api/projects/${projectId}/servers/${machine}/services`, {
      name: svc,
      projectId: project,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
}, 120_000);

describe('the master deploys and reads logs of its named app through core, as itself', () => {
  it('queues a deploy and a logs call under an active grant and answers with the agent’s reply', async () => {
    const grantId = await issued([APP]);
    const dep = await withAgent(deploy(master, APP, grantId), () => 'deployed the application');
    expect(dep.status, JSON.stringify(dep.body)).toBe(200);
    expect(dep.body.call).toMatchObject({
      app: APP,
      operation: 'deploy',
      state: 'succeeded',
      result: 'deployed the application',
    });
    const read = await withAgent(logs(master, APP, grantId, '&tail=5'), (c) =>
      c.params.tail === 5 ? 'server started' : 'wrong tail',
    );
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.call).toMatchObject({
      operation: 'logs',
      state: 'succeeded',
      result: 'server started',
    });
    const mine = await rows<{ action: string; actor_id: string; params: Record<string, unknown> }>(
      sql`SELECT action, actor_id, params FROM server_commands WHERE project_id = ${projectId} AND action IN ('broker_deploy', 'broker_logs') AND params->>'grantId' = ${grantId} ORDER BY created_at`,
    );
    expect(mine.map((r) => r.action)).toEqual(['broker_deploy', 'broker_logs']);
    expect(mine.every((r) => r.actor_id === masterId)).toBe(true);
    expect(Object.keys(mine[0]?.params ?? {}).sort()).toEqual(['app', 'grantId', 'handle']);
    expect(JSON.stringify(mine)).not.toMatch(/secret|token|bearer/i);
  });

  it('refuses a verb outside the grant operations by name, queueing nothing', async () => {
    const grantId = await issued([SIBLING], ['logs']);
    const before = await queued();
    const out = await deploy(master, SIBLING, grantId);
    expect(out.status).toBe(403);
    expect(JSON.stringify(out.body)).toContain('AGENT_BROKER_OPERATION_DENIED');
    expect(await queued()).toBe(before);
  });
});

describe('a call the grant does not name is refused by name before anything is queued', () => {
  it('another app of the project, another project’s app and an undeclared app are AGENT_BROKER_APP_DENIED', async () => {
    const grantId = await issued([APP]);
    const before = await queued();
    for (const app of [SIBLING, THEIRS, `undeclared-${tag}`]) {
      const out = await deploy(master, app, grantId);
      expect(out.status, app).toBe(403);
      expect(JSON.stringify(out.body), app).toContain('AGENT_BROKER_APP_DENIED');
      const read = await logs(master, app, grantId);
      expect(JSON.stringify(read.body), app).toContain('AGENT_BROKER_APP_DENIED');
    }
    expect(await queued()).toBe(before);
  });

  it('another account, an unknown grant and a malformed call are refused by name', async () => {
    const grantId = await issued([APP]);
    const before = await queued();
    expect(JSON.stringify((await deploy(stranger, APP, grantId)).body)).toContain(
      'AGENT_BROKER_GRANT_NOT_YOURS',
    );
    expect(JSON.stringify((await deploy(master, APP, randomUUID())).body)).toContain(
      'AGENT_BROKER_GRANT_UNKNOWN',
    );
    expect((await logs(master, APP, grantId, '&tail=501')).status).toBeGreaterThanOrEqual(400);
    expect(
      (await api(master, 'POST', `/api/projects/${projectId}/servers/broker/${APP}/deploy`, {}))
        .status,
    ).toBeGreaterThanOrEqual(400);
    expect(await queued()).toBe(before);
  });

  it('a revoked grant is refused by name, and a call queued before the revoke is rejected at the claim', async () => {
    const grantId = await issued([APP]);
    const waiting = await relayBrokerCall(
      {
        projectId,
        actor: { id: masterId, agency: 'agent' },
        grantId,
        app: APP,
        operation: 'deploy',
      },
      new Date(),
      0,
    );
    expect(waiting.ok).toBe(true);
    const commandId = waiting.ok ? waiting.call.commandId : '';
    expect((await api(owner, 'DELETE', `${grants()}/${grantId}`)).status).toBe(200);

    const claim = await api(agent, 'POST', `${commands()}/${commandId}/claim`, {});
    expect(claim.status).toBe(409);
    expect(JSON.stringify(claim.body)).toContain('AGENT_BROKER_GRANT_REVOKED');
    const [queuedRow] = await rows<{ state: string }>(
      sql`SELECT state FROM server_commands WHERE id = ${commandId}`,
    );
    expect(queuedRow?.state).toBe('rejected');

    // the revoked grant's history reads whole: its link to the grant and its approver's note
    const history = await api(master, 'GET', `${commands()}?server=${machine}&limit=200`);
    const revokeRow = (
      history.body.commands as { action: string; params: { grantId?: string } }[]
    ).find((c) => c.action === 'revoke_access' && c.params.grantId === grantId);
    expect(revokeRow, 'the revoke row names its grant').toBeTruthy();
    const listed = await api(master, 'GET', `${grants()}?mine=true`);
    const row = (listed.body.grants as { id: string; decisionNote: string; state: string }[]).find(
      (g) => g.id === grantId,
    );
    expect(row).toMatchObject({ state: 'revoked', decisionNote: NOTE });

    const before = await queued();
    const out = await deploy(master, APP, grantId);
    expect(out.status).toBe(409);
    expect(JSON.stringify(out.body)).toContain('AGENT_BROKER_GRANT_REVOKED');
    expect(JSON.stringify((await logs(master, APP, grantId)).body)).toContain(
      'AGENT_BROKER_GRANT_REVOKED',
    );
    expect(await queued()).toBe(before);
  });

  it('the command door does not order a broker call by hand', async () => {
    const out = await api(master, 'POST', commands(), {
      server: machine,
      service: APP,
      action: 'broker_deploy',
      params: {},
    });
    expect(out.status).toBeGreaterThanOrEqual(400);
  });
});
