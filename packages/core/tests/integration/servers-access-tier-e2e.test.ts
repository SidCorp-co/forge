// ISS-2418 c1, c2, c4: an agent's credential grant follows the tier policy, is recorded, and a word opens a held one.
// @direct-test-of packages/core/src/servers/access-tier.ts
// @direct-test-of packages/core/src/servers/access.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { keepTierApproval, openHeldActs } from '../../src/project-config/index.js';
import { api, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { setTierPolicy } from '../helpers/tier-policy.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const machine = `prod-docker-${tag}`;
const apps = `prod-coolify-${tag}`;
const APP = `shop-${tag}`;
let projectId = '';
let owner = '';
let ownerUserId = '';
let agent = '';
let agentId = '';

const base = () => `/api/projects/${projectId}/servers/access-grants`;
const ask = (token: string, body: Record<string, unknown>) => api(token, 'POST', base(), body);
const dbBody = () => ({
  server: machine,
  kind: 'db_readonly',
  scope: { database: 'hub' },
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});

beforeAll(async () => {
  const ownerUser = await createTestUser({ verified: true });
  const agentUser = await createTestUser({ kind: 'agent' });
  projectId = (await createTestProject(ownerUser.id)).id;
  await addProjectMember(projectId, agentUser.id, 'member');
  agentId = agentUser.id;
  ownerUserId = ownerUser.id;
  owner = await userToken(ownerUser.id);
  agent = await patToken(agentUser.id, [projectId]);
  const res = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: machine,
    approverIds: [ownerUserId],
    role: 'db',
    kind: 'docker',
    environment: 'prod',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const coolify = await api(owner, 'POST', `/api/projects/${projectId}/servers`, {
    name: apps,
    approverIds: [ownerUserId],
    role: 'apps',
    kind: 'coolify',
    environment: 'prod',
  });
  expect(coolify.status, JSON.stringify(coolify.body)).toBe(201);
  const svc = await api(owner, 'POST', `/api/projects/${projectId}/servers/${apps}/services`, {
    name: APP,
    projectId,
  });
  expect(svc.status, JSON.stringify(svc.body)).toBe(201);
}, 120_000);

const tokenBody = () => ({
  server: apps,
  service: APP,
  kind: 'app_token',
  scope: { apps: [APP] },
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});
const rootBody = () => ({
  server: machine,
  kind: 'root_session',
  scope: { reason: 'check the crm_app role grants changed on 28/12' },
});

describe('ISS-2418 c1, c2: an agent’s read-only database account follows the tier policy and is recorded', () => {
  const grantActs = async (grant: string) =>
    rows<{ door: string; act: string; token_id: string | null; detail: Record<string, string> }>(
      sql`SELECT door, act, token_id, detail FROM production_acts
           WHERE project_id = ${projectId}::uuid AND detail->>'grant' = ${grant}`,
    );
  const agentTokenIds = async () =>
    (
      await rows<{ id: string }>(
        sql`SELECT id FROM personal_access_tokens WHERE user_id = ${agentId}::uuid`,
      )
    ).map((r) => r.id);

  it('c1: under the starting policy it is approved at once on production, no person asked; c2: its act is recorded', async () => {
    const asked = await ask(agent, dbBody());
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const grant = asked.body.grant as { id: string; state: string };
    expect(grant.state).toBe('approved');
    const [act, ...more] = await grantActs(grant.id);
    expect(more).toHaveLength(0);
    expect(act).toMatchObject({ door: 'server.access.db_readonly', act: 'read' });
    expect(act?.detail).toMatchObject({ database: 'hub' });
    expect(await agentTokenIds()).toContain(act?.token_id);
  });

  it('c2: where the policy holds a production read, a person’s approval records the act with who approved it', async () => {
    const held = await setTierPolicy(owner, projectId, {
      allows: { production: { read: 'approval' } },
    });
    expect(held.status, JSON.stringify(held.body)).toBeLessThan(300);
    try {
      const grant = (await ask(agent, dbBody())).body.grant as { id: string; state: string };
      expect(grant.state).toBe('waiting_approval');
      expect(await grantActs(grant.id)).toHaveLength(0);
      const approved = await api(owner, 'POST', `${base()}/${grant.id}/approve`, {});
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
      const [act] = await grantActs(grant.id);
      expect(act?.detail).toMatchObject({ approvedBy: ownerUserId });
      expect(await agentTokenIds()).toContain(act?.token_id);
    } finally {
      await setTierPolicy(owner, projectId, { allows: { production: { read: 'allow' } } });
    }
  });
});

describe('ISS-2418 c1, c2, c4: an agent’s app token and root session follow the tier policy like an order', () => {
  const grantActs = async (grant: string) =>
    rows<{ door: string; act: string; token_id: string | null; detail: Record<string, string> }>(
      sql`SELECT door, act, token_id, detail FROM production_acts
           WHERE project_id = ${projectId}::uuid AND detail->>'grant' = ${grant}`,
    );

  it('c1: under the starting policy an app token is approved and a root session active at once, each recorded', async () => {
    const token = await ask(agent, tokenBody());
    expect(token.status, JSON.stringify(token.body)).toBe(201);
    const grant = token.body.grant as { id: string; state: string };
    expect(grant.state).toBe('approved');
    expect(await grantActs(grant.id)).toMatchObject([
      { door: 'server.access.app_token', act: 'write', detail: { apps: APP } },
    ]);
    const root = await ask(agent, rootBody());
    expect(root.status, JSON.stringify(root.body)).toBe(201);
    const opened = root.body.grant as { id: string; state: string };
    expect(opened.state).toBe('active');
    expect(await grantActs(opened.id)).toMatchObject([{ door: 'server.access.root_session' }]);
  });

  it('a person’s app token still waits for a holder of servers.approve who did not ask', async () => {
    const token = await ask(owner, tokenBody());
    expect((token.body.grant as { state: string }).state).toBe('waiting_approval');
  });

  it('c4: where the policy holds a production write, a token waits, and a person’s word opens the next ask once', async () => {
    const held = await setTierPolicy(owner, projectId, {
      allows: { production: { write: 'approval' } },
    });
    expect(held.status, JSON.stringify(held.body)).toBeLessThan(300);
    try {
      const first = (await ask(agent, tokenBody())).body.grant as { id: string; state: string };
      expect(first.state).toBe('waiting_approval');
      expect(await grantActs(first.id)).toHaveLength(0);
      const root = (await ask(agent, rootBody())).body.grant as { state: string };
      expect(root.state).toBe('waiting_approval');
      const waiting = (await openHeldActs(projectId, new Date(), 'write')).find(
        (h) => h.door === 'server.access.app_token',
      );
      expect(waiting?.resources).toEqual([{ kind: 'server', name: apps }]);
      await keepTierApproval({
        projectId,
        act: 'write',
        resource: { kind: 'server', name: apps },
        approvedBy: ownerUserId,
        recordedBy: agentId,
        cited: { rid: 'room-1', thread: 'thread-1', message: `msg-${tag}` },
        heldActId: waiting?.id as string,
      });
      const worded = (await ask(agent, tokenBody())).body.grant as { id: string; state: string };
      expect(worded.state).toBe('approved');
      expect((await grantActs(worded.id))[0]?.detail).toMatchObject({
        approvedBy: ownerUserId,
        message: `msg-${tag}`,
      });
      const again = (await ask(agent, tokenBody())).body.grant as { state: string };
      expect(again.state).toBe('waiting_approval');
    } finally {
      await setTierPolicy(owner, projectId, {});
    }
  });

  it('where the policy refuses a production write, an agent’s app token is refused by name and nothing is kept', async () => {
    const set = await setTierPolicy(owner, projectId, {
      allows: { production: { write: 'refuse' } },
    });
    expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
    try {
      const before = await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM server_access_grants WHERE project_id = ${projectId}::uuid`,
      );
      const refused = await ask(agent, tokenBody());
      expect(JSON.stringify(refused.body)).toContain('TIER_ACT_EXCEEDS');
      const after = await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM server_access_grants WHERE project_id = ${projectId}::uuid`,
      );
      expect(after[0]?.n).toBe(before[0]?.n);
    } finally {
      await setTierPolicy(owner, projectId, {});
    }
  });
});
