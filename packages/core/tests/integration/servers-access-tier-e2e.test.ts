/**
 * ISS-2418 c1, c2: an agent's read-only database account on a production machine follows the
 * project's tier policy like every act, waiting for a person only where the policy holds a read, and
 * the grant, approved at once or by a person, is recorded as a production act with its credential.
 *
 * @direct-test-of packages/core/src/servers/access-tier.ts
 * @direct-test-of packages/core/src/servers/access.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { setTierPolicy } from '../helpers/tier-policy.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const machine = `prod-docker-${tag}`;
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
}, 120_000);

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
