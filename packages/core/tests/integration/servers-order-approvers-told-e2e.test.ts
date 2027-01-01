/**
 * ISS-2347 (REQ-160, FB-1733): two prod exec orders waited 1.5 h with nobody who may approve them told.
 *
 * @direct-test-of packages/core/src/servers/order-wait-notices.ts
 * @direct-test-of packages/core/src/cases/order-settle.ts
 * @direct-test-of packages/core/src/cases/service.ts
 * @direct-test-of packages/core/src/cases/access.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { settleOrderCases } from '../../src/cases/index.js';
import { mintPat } from '../../src/credentials/pat.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { tellWaitingOrders } from '../../src/servers/index.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const prod = `prod-k8s-${tag}`;
const plain = `plain-k8s-${tag}`;
const solo = `solo-k8s-${tag}`;
const ARGV = ['php', 'artisan', 'migrate', '--force'];
const MIN = 60_000;

let projectId: string;
let ownerId: string;
let rotoId: string;
let memberId: string;
let owner: string;
let roto: string;
let member: string;
let agent: string;

const servers = () => `/api/projects/${projectId}/servers`;

type Notice = { title: string; body: string | null; dedupe_key: string | null };
const bell = (userId: string) =>
  rows<Notice>(sql`
    SELECT n.title, n.body, n.dedupe_key FROM notifications n
      JOIN notification_delivery_members m ON m.notification_id = n.id
      JOIN notification_deliveries d ON d.id = m.delivery_id
     WHERE d.user_id = ${userId} AND n.type = 'server_order_waiting' AND n.project_id = ${projectId}
     ORDER BY n.created_at`);
const about = async (userId: string, id: string) =>
  (await bell(userId)).filter((n) =>
    (n.dedupe_key ?? '').startsWith(`server-order-waiting:${id}:`),
  );

async function order(server = prod): Promise<string> {
  const res = await api(agent, 'POST', `${servers()}/commands`, {
    server,
    action: 'exec',
    params: { target: 'deployment/api', command: ARGV },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect(res.body.command).toMatchObject({ state: 'waiting_approval' });
  return (res.body.command as { id: string }).id;
}

const openCase = (token: string, body: Record<string, unknown>) =>
  api(token, 'POST', `/api/projects/${projectId}/cases`, {
    title: 'Approve the migrate order',
    as: 'master',
    message: 'Two prod migrate orders wait on you; the deploy is blocked on them.',
    ...body,
  });

const refusal = (body: Record<string, unknown>) => JSON.stringify(body);

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const rotoUser = await createTestUser({ verified: true });
  const memberUser = await createTestUser({ verified: true });
  const agentUser = await createTestUser({ kind: 'agent' });
  projectId = (await createTestProject(ownerUser.id)).id;
  // ISS-2418: a write waits only where the project's own tier policy holds it, as this one does
  const held = { write: 'approval' };
  await seedTierPolicy(projectId, {
    allows: { development: held, staging: held, production: held },
  });
  await addProjectMember(projectId, rotoUser.id, 'admin');
  await addProjectMember(projectId, memberUser.id, 'member');
  await addProjectMember(projectId, agentUser.id, 'member');
  ownerId = ownerUser.id;
  rotoId = rotoUser.id;
  memberId = memberUser.id;
  await rows(sql`UPDATE users SET display_name = 'Mia Master' WHERE id = ${agentUser.id}`);
  owner = await userToken(ownerUser.id);
  roto = await userToken(rotoUser.id);
  member = await userToken(memberUser.id);
  agent = (
    await mintPat({
      permissions: ['*'],
      userId: agentUser.id,
      name: 'master',
      projectIds: [projectId],
      grantEpoch: PAT_GRANT_EPOCH,
    })
  ).plaintext;
  for (const [name, approverIds] of [
    [prod, [ownerId, rotoId]],
    [plain, []],
    [solo, [ownerId]],
  ] as const) {
    const res = await api(owner, 'POST', servers(), {
      name,
      approverIds,
      role: 'api',
      kind: 'k8s',
      mode: 'direct_key',
      environment: 'prod',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
}, 120_000);

describe('the approvers of a waiting order are told once at once (BC-1)', () => {
  it('tells each approver in their bell what waits, who asked and since when, and no argv', async () => {
    const id = await order();
    const t0 = new Date();
    await tellWaitingOrders(t0);
    for (const who of [ownerId, rotoId]) {
      const told = await about(who, id);
      expect(told, `approver ${who}`).toHaveLength(1);
      const [n] = told;
      expect(n?.title).toContain(prod);
      expect(n?.body).toContain('exec');
      expect(n?.body).toContain('Mia Master');
      expect(n?.body).toMatch(/since \d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z/);
      expect(`${n?.title} ${n?.body}`).not.toContain('migrate');
    }
    expect(await about(memberId, id)).toHaveLength(0);
    await tellWaitingOrders(new Date(t0.getTime() + 5 * MIN));
    expect(await about(ownerId, id)).toHaveLength(1);
  });

  it('tells the project admins to name an approver where the machine names none', async () => {
    const id = await order(plain);
    await tellWaitingOrders(new Date());
    const [n] = await about(ownerId, id);
    expect(n?.title).toContain('no approver');
    expect(await about(memberId, id)).toHaveLength(0);
  });
});

describe('an order still waiting at 30 minutes is told once more, then never (BC-2)', () => {
  it('reminds at 30 minutes, once, and never again', async () => {
    const id = await order();
    const t0 = new Date();
    await tellWaitingOrders(t0);
    await tellWaitingOrders(new Date(t0.getTime() + 29 * MIN));
    expect(await about(rotoId, id)).toHaveLength(1);
    await tellWaitingOrders(new Date(t0.getTime() + 31 * MIN));
    const twice = await about(rotoId, id);
    expect(twice).toHaveLength(2);
    expect(twice[1]?.title).toContain('Still waiting');
    await tellWaitingOrders(new Date(t0.getTime() + 120 * MIN));
    expect(await about(rotoId, id)).toHaveLength(2);
  });

  it('tells a decided order no further', async () => {
    const id = await order();
    const t0 = new Date();
    await tellWaitingOrders(t0);
    const ok = await api(owner, 'POST', `${servers()}/commands/${id}/reject`, {});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    await tellWaitingOrders(new Date(t0.getTime() + 31 * MIN));
    expect(await about(rotoId, id)).toHaveLength(1);
  });
});

describe('a master opens a case to the approver of a waiting order (BC-3)', () => {
  it('refuses an approver seat with no order, and an order that does not wait, by name', async () => {
    const bare = await openCase(agent, { seats: [{ role: 'approver' }] });
    expect(bare.status).toBe(422);
    expect(refusal(bare.body)).toContain('CASE_APPROVER_ORDER_REQUIRED');
    const id = await order();
    await api(owner, 'POST', `${servers()}/commands/${id}/reject`, {});
    const done = await openCase(agent, { order: id, waitOn: { role: 'approver' } });
    expect(done.status).toBe(409);
    expect(refusal(done.body)).toContain('CASE_APPROVER_ORDER_NOT_WAITING');
  });

  it('reaches the approvers, lets one of them say, and refuses a member outside the set', async () => {
    const id = await order();
    const opened = await openCase(agent, { order: id, waitOn: { role: 'approver' } });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const caseId = String(opened.body.id);
    expect(opened.body).toMatchObject({
      state: 'waiting',
      order: id,
      waitingOn: { role: 'approver', projectId },
    });
    for (const who of [ownerId, rotoId]) {
      expect((await bell(who)).map((n) => n.title)).toContainEqual(
        expect.stringContaining(`case asks you about the order on ${prod}`),
      );
    }
    const outsider = await api(member, 'POST', `/api/cases/${caseId}/messages`, {
      as: 'approver',
      body: 'I approve it.',
    });
    expect(refusal(outsider.body)).toContain('CASE_ROLE_NOT_HELD');
    const said = await api(roto, 'POST', `/api/cases/${caseId}/messages`, {
      as: 'approver',
      body: 'Looking at it now.',
      waitOn: { role: 'master' },
    });
    expect(said.status, JSON.stringify(said.body)).toBe(200);
  });

  it('refuses the approver seat to a servers.approve holder outside the machine’s set', async () => {
    const opened = await openCase(agent, {
      order: await order(solo),
      waitOn: { role: 'approver' },
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const caseId = String(opened.body.id);
    expect((await bell(rotoId)).map((n) => n.title)).not.toContainEqual(
      expect.stringContaining(`order on ${solo}`),
    );
    const outside = await api(roto, 'POST', `/api/cases/${caseId}/messages`, {
      as: 'approver',
      body: 'I approve it.',
    });
    expect(outside.status).toBe(403);
    expect(refusal(outside.body)).toContain('approver set');
    const named = await api(owner, 'POST', `/api/cases/${caseId}/messages`, {
      as: 'approver',
      body: 'Approving after the backup.',
      waitOn: { role: 'master' },
    });
    expect(named.status, JSON.stringify(named.body)).toBe(200);
  });

  it('closes the case when the order is approved, refused or withdrawn', async () => {
    const cases: Record<string, string> = {};
    const orders: Record<string, string> = {};
    for (const end of ['approved', 'refused', 'withdrawn']) {
      orders[end] = await order();
      const opened = await openCase(agent, { order: orders[end], waitOn: { role: 'approver' } });
      expect(opened.status, JSON.stringify(opened.body)).toBe(201);
      cases[end] = String(opened.body.id);
    }
    await settleOrderCases(new Date());
    const open = await api(owner, 'GET', `/api/cases/${cases.approved}`);
    expect(open.body).toMatchObject({ state: 'waiting' });

    await api(owner, 'POST', `${servers()}/commands/${orders.approved}/approve`, {});
    await api(roto, 'POST', `${servers()}/commands/${orders.refused}/reject`, {});
    await rows(sql`DELETE FROM server_commands WHERE id = ${orders.withdrawn ?? ''}`);
    await settleOrderCases(new Date());
    for (const [end, word] of [
      ['approved', 'approved'],
      ['refused', 'refused'],
      ['withdrawn', 'withdrawn'],
    ] as const) {
      const read = await api(owner, 'GET', `/api/cases/${cases[end]}`);
      expect(read.body, end).toMatchObject({ state: 'resolved', waitingOn: null });
      expect(String(read.body.outcome), end).toContain(word);
    }
  });
});

describe('the 2026-12-29 case, replayed (BC-4)', () => {
  it('two orders waiting 1.5 h with nobody told are told at once, at 30 minutes, and the case reaches the approver', async () => {
    const ids = [await order(), await order()];
    const waitedSince = new Date(Date.now() - 90 * MIN);
    for (const id of ids) {
      await rows(
        sql`UPDATE server_commands SET created_at = ${sqlTimestamp(waitedSince)} WHERE id = ${id}`,
      );
      expect(await about(ownerId, id)).toHaveLength(0);
    }
    const t0 = new Date();
    await tellWaitingOrders(t0);
    for (const id of ids) {
      const told = await about(ownerId, id);
      expect(told).toHaveLength(1);
      expect(told[0]?.body).toContain(`since ${waitedSince.toISOString().slice(0, 16)}Z`);
    }
    await tellWaitingOrders(new Date(t0.getTime() + 30 * MIN));
    for (const id of ids) expect(await about(ownerId, id)).toHaveLength(2);

    const opened = await openCase(agent, { order: ids[0], waitOn: { role: 'approver' } });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    expect((await bell(ownerId)).map((n) => n.title)).toContainEqual(
      expect.stringContaining('case asks you about the order'),
    );
  });
});
