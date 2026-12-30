/**
 * An agent's root_session (ISS-2377, FB-1797, FB-1796), through the app against real Postgres: its
 * reason takes a role name and a date and states one limit, the grant as asked and as read back names
 * the doors that open its session, a claim of it is refused naming them, and on a host machine, where
 * core runs no session line, an agent is refused before approval naming the commands door.
 *
 * @direct-test-of packages/core/src/servers/access.ts
 * @direct-test-of packages/core/src/servers/access-rows.ts
 * @direct-test-of packages/core/src/servers/access-rules.ts
 */

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, patToken, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';

const tag = randomUUID().slice(0, 6).replace(/[0-9]/g, 'x');
const name = (base: string) => `${base}-${tag}`;

let projectId: string;
let owner: string;
let ownerUserId: string;
let member: string;
let agent: string;

const base = () => `/api/projects/${projectId}/servers/access-grants`;
const ask = (token: string, body: Record<string, unknown>) => api(token, 'POST', base(), body);

async function declare(project: string, server: string, kind: string, environment: string) {
  const res = await api(owner, 'POST', `/api/projects/${project}/servers`, {
    name: server,
    approverIds: [ownerUserId],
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
  await addProjectMember(projectId, memberUser.id, 'member');
  await addProjectMember(projectId, agentUser.id, 'member');
  owner = await userToken(ownerUser.id);
  ownerUserId = ownerUser.id;
  member = await userToken(memberUser.id);
  agent = await patToken(agentUser.id, [projectId]);
  await declare(projectId, name('prod-docker'), 'docker', 'prod');
}, 120_000);

describe("an agent's root_session says how its session opens, and is refused where it would run nothing (ISS-2377)", () => {
  const rootBody = (server: string, reason = 'check the crm_app role grants changed on 28/12') => ({
    server,
    kind: 'root_session',
    scope: { reason },
  });

  it('on a docker machine: taken with a role name and a date, read back and refused a claim naming the session doors', async () => {
    const asked = await ask(agent, rootBody(name('prod-docker')));
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const waiting = asked.body.grant as { id: string; state: string; use: string };
    expect(waiting.state).toBe('waiting_approval');
    expect(waiting.use).toContain('servers/sessions { grantId }');
    expect(waiting.use).toContain('servers/session-lines');
    expect(waiting.use).toContain('waiting for its own approval');

    const approved = await api(owner, 'POST', `${base()}/${waiting.id}/approve`, {});
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.grant).toMatchObject({ state: 'active', handle: null, handoffPath: null });
    const mine = await api(agent, 'GET', `${base()}?mine=true`);
    const read = (mine.body.grants as { id: string; use: string }[]).find(
      (g) => g.id === waiting.id,
    );
    expect(read?.use).toContain('servers/sessions { grantId }');
    expect(read?.use).toContain('servers/session-lines');

    const claim = await api(agent, 'POST', `${base()}/${waiting.id}/claim`, {});
    expect(claim.status).toBe(409);
    const said = JSON.stringify(claim.body);
    expect(said).toContain('SERVER_ACCESS_NOT_READY');
    expect(said).toContain('servers/sessions { grantId }');
    expect(said).toContain('servers/session-lines');

    const opened = await api(agent, 'POST', `/api/projects/${projectId}/servers/sessions`, {
      grantId: waiting.id,
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
  });

  it('on a host machine: an agent is refused before approval naming the commands door, a person is not', async () => {
    await declare(projectId, name('prod-host'), 'host', 'prod');
    const refused = await ask(agent, rootBody(name('prod-host')));
    expect(refused.status).toBeGreaterThanOrEqual(400);
    const said = JSON.stringify(refused.body);
    expect(said).toContain('SERVER_ACCESS_KIND_UNSUPPORTED');
    expect(said).toContain('servers/commands');
    const person = await ask(member, rootBody(name('prod-host')));
    expect(person.status, JSON.stringify(person.body)).toBe(201);
    expect((person.body.grant as { use: string }).use).toContain('core runs no session line');
  });

  it('states one reason limit: one over it is refused naming that number, never another', async () => {
    const over = await ask(
      agent,
      rootBody(name('prod-docker'), `free ${'disk '.repeat(60)}`.slice(0, 201)),
    );
    const said = JSON.stringify(over.body);
    expect(said).toContain('SERVER_ACCESS_SCOPE_DENIED');
    expect(said).toContain('up to 200 characters');
    expect(said).not.toMatch(/\b300\b/);
  });
});
