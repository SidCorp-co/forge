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
 * @direct-test-of packages/core/src/servers/access-standing.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { relayBrokerCall } from '../../src/servers/broker-relay.js';
import { api, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

const HELD_PRODUCTION = { allows: { production: { write: 'approval', configure: 'approval' } } };
const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const machine = `broker-coolify-${tag}`;
const APP = `webmail-${tag}`;
const SIBLING = `sibling-${tag}`;
const THEIRS = `theirs-${tag}`;

let projectId: string;
let otherProjectId: string;
let owner: string;
let ownerUserId: string;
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
  // ISS-2418: a person's own grant waits only where the tier policy holds it, as this one does
  await seedTierPolicy(projectId, HELD_PRODUCTION);
  otherProjectId = (await createTestProject(ownerUser.id)).id;
  for (const u of [masterUser, strangerUser, agentUser])
    await addProjectMember(projectId, u.id, 'member');
  masterId = masterUser.id;
  owner = await userToken(ownerUser.id);
  ownerUserId = ownerUser.id;
  master = await userToken(masterUser.id);
  stranger = await userToken(strangerUser.id);
  agent = await patToken(agentUser.id, [projectId]);
  const declared = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: machine,
    approverIds: [ownerUserId],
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

type Row = {
  id: string;
  action: string;
  state: string;
  actor_id: string | null;
  params: Record<string, unknown>;
  result: string | null;
};
const denials = (grantId: string) =>
  rows<Row>(
    sql`SELECT id, action, state, actor_id, params, result FROM server_commands WHERE project_id = ${projectId} AND action = 'broker_denied' AND params->>'grantId' = ${grantId} ORDER BY created_at`,
  );
const commandRows = async () =>
  (
    await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM server_commands WHERE project_id = ${projectId} AND action IN ('broker_deploy', 'broker_logs')`,
    )
  )[0]?.n;

describe('a refused relayed call leaves one history row and nothing else (ISS-1964)', () => {
  it('every AGENT_BROKER_* refusal is one row: who asked, the grant, the app, the operation, the code', async () => {
    const grantId = await issued([APP], ['logs']);
    const handle = (
      await rows<{ handle: string }>(
        sql`SELECT handle FROM server_access_grants WHERE id = ${grantId}`,
      )
    )[0]?.handle as string;
    expect(handle).toMatch(/^forge_at_/);
    const before = await commandRows();

    expect((await deploy(master, APP, grantId)).status).toBe(403); // OPERATION_DENIED (logs only)
    expect((await logs(master, SIBLING, grantId)).status).toBe(403); // APP_DENIED
    expect((await deploy(stranger, APP, grantId)).status).toBe(403); // NOT_YOURS
    const ghost = randomUUID();
    expect((await deploy(master, APP, ghost)).status).toBeGreaterThanOrEqual(400); // UNKNOWN (no machine to name)
    const gone = await issued([APP]);
    expect((await api(master, 'DELETE', `${grants()}/${gone}`)).status).toBe(200);
    expect((await deploy(master, APP, gone)).status).toBe(409); // REVOKED
    const lapsed = await issued([APP]);
    await rows(
      sql`UPDATE server_access_grants SET expires_at = now() - interval '1 minute' WHERE id = ${lapsed}`,
    );
    expect((await deploy(master, APP, lapsed)).status).toBe(409); // EXPIRED

    const seen = async (id: string) => (await denials(id)).map((r) => r.params.code);
    expect(
      (await denials(grantId)).every((r) =>
        /^AGENT_BROKER_[A-Z_]+: refused before/.test(r.result ?? ''),
      ),
    ).toBe(true);
    expect(await seen(grantId)).toEqual([
      'AGENT_BROKER_OPERATION_DENIED',
      'AGENT_BROKER_APP_DENIED',
      'AGENT_BROKER_GRANT_NOT_YOURS',
    ]);
    expect(await seen(ghost)).toEqual(['AGENT_BROKER_GRANT_UNKNOWN']);
    expect(await seen(gone)).toEqual(['AGENT_BROKER_GRANT_REVOKED']);
    expect(await seen(lapsed)).toEqual(['AGENT_BROKER_GRANT_EXPIRED']);

    const [op, appDenied, notYours] = await denials(grantId);
    expect(op).toMatchObject({ actor_id: masterId, state: 'rejected' });
    expect(op?.params).toEqual({
      grantId,
      app: APP,
      operation: 'deploy',
      code: 'AGENT_BROKER_OPERATION_DENIED',
    });
    expect(appDenied?.params).toMatchObject({ app: SIBLING, operation: 'logs' });
    expect(notYours?.actor_id).not.toBe(masterId);
    // the master reads it back in the project server history
    const history = await api(master, 'GET', `${commands()}?server=${machine}&limit=200`);
    const read = (history.body.commands as { action: string; params: { code?: string } }[]).filter(
      (c) => c.action === 'broker_denied',
    );
    expect(read.map((c) => c.params.code)).toContain('AGENT_BROKER_APP_DENIED');
    // no command row was created, and no token or handle is in any denial row
    expect(await commandRows()).toBe(before);
    const all = [
      ...(await denials(grantId)),
      ...(await denials(ghost)),
      ...(await denials(gone)),
      ...(await denials(lapsed)),
    ];
    expect(JSON.stringify(all)).not.toContain(handle);
    expect(JSON.stringify(read)).not.toContain(handle);
    expect(JSON.stringify(all)).not.toMatch(/forge_at_|bearer|"handle"/i);
  });

  it('a denied row is never claimable, never listed as work, and the agent claim path ignores it', async () => {
    const grantId = await issued([APP]);
    await logs(master, SIBLING, grantId);
    const [row] = await denials(grantId);
    expect(row?.state).toBe('rejected');
    const work = await api(agent, 'GET', `${commands()}?state=approved&limit=200`);
    expect((work.body.commands as { id: string }[]).map((c) => c.id)).not.toContain(row?.id);
    const claim = await api(agent, 'POST', `${commands()}/${row?.id}/claim`, {});
    expect(claim.status).toBe(409);
    const [after] = await rows<{ state: string; claimed_at: string | null }>(
      sql`SELECT state, claimed_at FROM server_commands WHERE id = ${row?.id}`,
    );
    expect(after).toMatchObject({ state: 'rejected', claimed_at: null });
  });

  it('a flood of the same refused call is one row a minute; a distinct key is its own row; a cap bounds names', async () => {
    const grantId = await issued([APP]);
    for (let i = 0; i < 6; i++) await deploy(master, SIBLING, grantId);
    expect((await denials(grantId)).length).toBe(1);
    await logs(master, SIBLING, grantId);
    expect((await denials(grantId)).length).toBe(2);
    // the window: a row older than a minute does not hide the next refusal
    await rows(
      sql`UPDATE server_commands SET created_at = now() - interval '2 minutes' WHERE project_id = ${projectId} AND action = 'broker_denied' AND params->>'grantId' = ${grantId}`,
    );
    await deploy(master, SIBLING, grantId);
    expect((await denials(grantId)).length).toBe(3);
    const flooder = await issued([APP]);
    for (let i = 0; i < 40; i++) await deploy(master, `flood-${i}-${tag}`, flooder);
    const [{ n } = { n: '0' }] = await rows<{ n: string }>(
      sql`SELECT count(*)::text AS n FROM server_commands WHERE project_id = ${projectId} AND action = 'broker_denied' AND actor_id = ${masterId} AND created_at > now() - interval '1 minute'`,
    );
    expect(Number(n)).toBeGreaterThan(0);
    expect(Number(n)).toBeLessThanOrEqual(30);
  });
});

describe('a grantee gives back its own access grant (ISS-1961)', () => {
  it('the grantee revokes its own grant; history says given back by the grantee; the relay refuses and the agent drops its record', async () => {
    const grantId = await issued([APP]);
    const out = await api(master, 'DELETE', `${grants()}/${grantId}`);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body.grant).toMatchObject({ id: grantId, state: 'revoked' });
    const history = await api(master, 'GET', `${commands()}?server=${machine}&limit=200`);
    const row = (
      history.body.commands as {
        action: string;
        params: { grantId?: string };
        result: string;
        actor: { id: string };
      }[]
    ).find((c) => c.action === 'revoke_access' && c.params.grantId === grantId);
    expect(row?.result).toContain('given back by the grantee');
    expect(row?.actor.id).toBe(masterId);
    const refused = await deploy(master, APP, grantId);
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain('AGENT_BROKER_GRANT_REVOKED');
    const pending = await api(agent, 'GET', `${grants()}?drop=pending`);
    expect((pending.body.grants as { id: string }[]).map((g) => g.id)).toContain(grantId);
  });

  it('an approver revoke is not called a give-back', async () => {
    const grantId = await issued([APP]);
    expect((await api(owner, 'DELETE', `${grants()}/${grantId}`)).status).toBe(200);
    const [r] = await rows<{ result: string }>(
      sql`SELECT result FROM server_commands WHERE action = 'revoke_access' AND params->>'grantId' = ${grantId}`,
    );
    expect(r?.result).not.toContain('given back');
  });

  it('another grantee’s grant stays servers.approve, refused by name, and stays live', async () => {
    const grantId = await issued([APP]);
    const out = await api(stranger, 'DELETE', `${grants()}/${grantId}`);
    expect(out.status).toBe(403);
    expect(JSON.stringify(out.body)).toContain('servers.approve');
    const unknown = await api(stranger, 'DELETE', `${grants()}/${randomUUID()}`);
    expect(unknown.status).toBe(403);
    const [still] = await rows<{ revoked_at: string | null }>(
      sql`SELECT revoked_at FROM server_access_grants WHERE id = ${grantId}`,
    );
    expect(still?.revoked_at).toBeNull();
  });
});
