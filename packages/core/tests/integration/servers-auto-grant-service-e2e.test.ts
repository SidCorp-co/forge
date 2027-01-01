// An Auto grant for one service of a machine that carries several, through the app against real Postgres (ISS-2044).
// @direct-test-of packages/core/src/servers/grants.ts
// @direct-test-of packages/core/src/servers/grant-cover.ts
// @direct-test-of packages/core/src/servers/commands.ts
// @direct-test-of packages/core/src/servers/rules.ts

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, type Body, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';
import { seedTierPolicy } from '../helpers/tier-policy.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const box = `prod-coolify-${tag}`;
const elsewhere = `prod-k8s-${tag}`;

let projectId: string;
let owner: string;
let agent: string;
let agentId: string;

const list = (body: Body, key: string) => body[key] as Record<string, unknown>[];
const inOneDay = () => new Date(Date.now() + 86_400_000).toISOString();
const grant = (body: Record<string, unknown>) =>
  api(owner, 'POST', `/api/projects/${projectId}/servers/auto-grants`, body);

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const agentUser = await createTestUser({ kind: 'agent' });
  projectId = (await createTestProject(ownerUser.id)).id;
  await seedTierPolicy(projectId, { allows: { production: { write: 'approval' } } });
  await addProjectMember(projectId, agentUser.id, 'member');
  agentId = agentUser.id;
  owner = await userToken(ownerUser.id);
  agent = await patToken(agentUser.id, [projectId]);
  for (const [server, kind] of [
    [box, 'coolify'],
    [elsewhere, 'k8s'],
  ] as const) {
    const res = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
      name: server,
      approverIds: [ownerUser.id],
      role: 'api',
      kind,
      ...(kind === 'k8s' ? { mode: 'direct_key' } : {}),
      environment: 'prod',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
}, 120_000);

describe('an Auto grant of one service (ISS-2044)', () => {
  it('is made for one service of a machine with several by naming it, refused naming the missing field without it, and runs unapproved on that service alone ', async () => {
    const second = await api(owner, 'POST', `/api/projects/${projectId}/servers/${box}/services`, {
      name: 'shop-two',
      projectId,
    });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    const cell = {
      environment: 'prod',
      action: 'restart',
      granteeId: agentId,
      expiresAt: inOneDay(),
    };
    const unnamed = await grant({ ...cell, server: box });
    expect(unnamed.status).toBe(422);
    expect(unnamed.body).toMatchObject({ code: 'SERVER_SERVICE_REQUIRED' });
    expect(JSON.stringify(unnamed.body)).toContain('"path":"/service"');
    expect(JSON.stringify(unnamed.body)).toContain('shop-two');
    const alone = await grant({ ...cell, service: 'shop-two' });
    expect(JSON.stringify(alone.body)).toContain('named without its machine');
    const unknown = await grant({ ...cell, server: box, service: 'nope' });
    expect(JSON.stringify(unknown.body)).toContain('SERVER_AUTO_CELL_DENIED');

    const made = await grant({ ...cell, server: box, service: 'shop-two' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.grant).toMatchObject({ server: box, service: 'shop-two' });
    const grantId = (made.body.grant as { id: string }).id;

    const orderOn = (server: string, service: string, target: string) =>
      api(agent, 'POST', `/api/projects/${projectId}/servers/commands`, {
        server,
        service,
        action: 'restart',
        params: { target },
      });
    const app = 'e8c44sko84gowc8o4s008sg0';
    expect((await orderOn(box, box, app)).body.command).toMatchObject({
      state: 'waiting_approval',
      grantId: null,
    });
    expect((await orderOn(elsewhere, elsewhere, 'deployment/api')).body.command).toMatchObject({
      state: 'waiting_approval',
    });

    const auto = (await orderOn(box, 'shop-two', app)).body.command as { id: string };
    expect(auto).toMatchObject({ state: 'approved', mode: 'auto', grantId });
    const at = `/api/projects/${projectId}/servers/commands/${auto.id}`;
    const { signature } = (await api(agent, 'POST', `${at}/claim`, {})).body;
    const read = (startedAt: string) => ({
      status: 'running:healthy',
      name: 'shop',
      image: 'ghcr.io/sidcorp/shop',
      tag: 'v1.2.3',
      imageId: `sha256:${'a'.repeat(64)}`,
      startedAt,
    });
    const before = read('2026-12-22T13:13:03.249123456Z');
    const after = read('2026-12-23T01:02:03.4Z');
    const result = `${app} restarted: running:healthy -> running:healthy`;
    await api(agent, 'POST', `${at}/report`, { signature, ok: true, before, after, result });
    const history = await api(
      owner,
      'GET',
      `/api/projects/${projectId}/servers/commands?server=${box}`,
    );
    expect(list(history.body, 'commands').find((c) => c.id === auto.id)).toMatchObject({
      actor: { id: agentId, agency: 'agent' },
      service: 'shop-two',
      action: 'restart',
      state: 'succeeded',
      mode: 'auto',
      approver: null,
      grantId,
      before,
      after,
      result,
    });

    // ISS-2095 c2: a report that carries no `before` leaves the row saying why, never a bare null
    const blind = (await orderOn(box, 'shop-two', app)).body.command as { id: string };
    const blindAt = `/api/projects/${projectId}/servers/commands/${blind.id}`;
    const claimed = (await api(agent, 'POST', `${blindAt}/claim`, {})).body;
    await api(agent, 'POST', `${blindAt}/report`, {
      signature: claimed.signature,
      ok: true,
      after,
      result,
    });
    const again = await api(
      owner,
      'GET',
      `/api/projects/${projectId}/servers/commands?server=${box}`,
    );
    expect(list(again.body, 'commands').find((c) => c.id === blind.id)).toMatchObject({
      mode: 'auto',
      grantId,
      before: { unread: expect.stringContaining('carried no `before`') },
      after,
    });
    await api(owner, 'DELETE', `/api/projects/${projectId}/servers/auto-grants/${grantId}`);
  });
});
