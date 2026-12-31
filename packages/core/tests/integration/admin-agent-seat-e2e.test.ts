import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';

// @direct-test-of packages/core/src/development/needs-you-cases.ts
// @direct-test-of packages/core/src/cases/owner-wait.ts
// @direct-test-of packages/core/src/cases/access.ts
//
// ISS-2394 c6 (REQ-129): an ask for an act that takes project.admin waits on the admin_agent seat. It
// stands in the Needs you of the project's admin member or agent, never of an organization's person.

const w = new AgentWorld();
let owner = '';
let orgAdmin = '';
type Json = Record<string, unknown>;

const ask = {
  body: 'Bind the repository: the connection that covers it is named above.',
  options: [{ label: 'Bound' }, { label: 'I could not' }],
  recommendation: 'Bound',
};
const open = (waitOn: Json, title: string) =>
  api(owner, 'POST', `/api/projects/${w.projectId}/cases`, {
    title,
    as: 'room_agent',
    message: ask.body,
    seats: [{ role: 'master' }, { role: 'owner' }, { role: 'admin_agent' }],
    waitOn,
    options: ask.options,
    recommendation: ask.recommendation,
  });
const decisionOf = async (token: string, caseId: string) => {
  const read = await api(token, 'GET', `/api/projects/${w.projectId}/needs-you/decisions`);
  expect(read.status, JSON.stringify(read.body)).toBe(200);
  return (read.body.decisions as { id: string; answers: { path: string; body: Json }[] }[]).find(
    (d) => d.id === `case:${caseId}`,
  );
};

beforeAll(async () => {
  await w.openAgent({ sharedRoom: true });
  owner = await userToken(w.ownerId);
  const person = await createTestUser({ verified: true });
  await rows(
    sql`INSERT INTO organization_members (org_id, user_id, role)
        SELECT org_id, ${person.id}, 'admin' FROM projects WHERE id = ${w.projectId}`,
  );
  orgAdmin = await userToken(person.id);
}, 120_000);

afterAll(() => w.stop());

describe('the admin_agent seat reaches the agent holding project.admin (ISS-2394 c6)', () => {
  it('is refused by name while nobody but the organization owner holds project.admin', async () => {
    const res = await open({ role: 'admin_agent' }, 'Nobody to take it');
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(JSON.stringify(res.body)).toContain('CASE_WAIT_TARGET_INVALID');
  });

  it.each([
    ['an account signing in as a person', userToken],
    [
      'its access token',
      async (id: string) =>
        (
          await mintPat({
            permissions: ['*'],
            userId: id,
            name: 'orchestrator',
            projectIds: [w.projectId],
            grantEpoch: PAT_GRANT_EPOCH,
          })
        ).plaintext,
    ],
  ])('stands in the admin member’s Needs you, read by %s, and not the owner’s', async (_, sign) => {
    const account = await createTestUser({ verified: true });
    await addProjectMember(w.projectId, account.id, 'admin');
    const orchestrator = await sign(account.id);

    const res = await open({ role: 'admin_agent' }, 'Bind the source repository');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = String(res.body.id);
    expect(await decisionOf(owner, id)).toBeUndefined();
    expect(await decisionOf(orgAdmin, id)).toBeUndefined();
    const mine = await decisionOf(orchestrator, id);
    expect(mine, 'the ask is in the admin agent’s Needs you').toBeDefined();

    const person = await api(owner, 'POST', `/api/cases/${id}/messages`, {
      as: 'admin_agent',
      body: 'Bound',
    });
    expect(person.status, JSON.stringify(person.body)).toBe(403);
    expect(JSON.stringify(person.body)).toContain('CASE_ROLE_NOT_HELD');

    const press = mine?.answers[0];
    const sent = await api(orchestrator, 'POST', press?.path ?? '', press?.body);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body).toMatchObject({ state: 'open', waitingOn: null });
    expect(await decisionOf(orchestrator, id)).toBeUndefined();
  });
});
