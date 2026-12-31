/**
 * ISS-2394: galewshot's room agent asked the owner to connect a repository the organization's GitHub
 * App installation already covered, with an orchestrator agent holding project.admin. Planted here:
 * no source binding, a covering connection, an admin agent. The refusal, the master's prompt, the
 * room's project facts and the capability check each name that connection and that agent.
 *
 * @direct-test-of packages/core/src/integrations/source-host/access.ts
 * @direct-test-of packages/core/src/integrations/source-host/resolve.ts
 * @direct-test-of packages/core/src/permissions/admins-to-ask.ts
 * @direct-test-of packages/core/src/support/project-read.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { INSTANCE_OWNER_ID, recordInstallation } from '../../src/integrations/github/index.js';
import { createConnection } from '../../src/integrations/index.js';
import { resolveSourceHost } from '../../src/integrations/source-host/index.js';
import { servedCheckoutOrientation } from '../../src/prompt/checkout-orientation.js';
import { readProjectFacts } from '../../src/support/project-read.js';
import type { RoomRow } from '../../src/support/store.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const REPO = 'github.com/SidCorp-co/galewshot';
let owner: string;
let project: { id: string; slug: string; orgId: string };
let connectionId: string;

beforeEach(async () => {
  await truncateAll();
  owner = (await createTestUser({ verified: true })).id;
  await rows(sql`UPDATE users SET display_name = 'chuongld' WHERE id = ${owner}`);
  project = await createTestProject(owner);
  await addProjectMember(project.id, owner, 'owner');
  const roto = (await createTestUser({ kind: 'agent' })).id;
  await rows(sql`UPDATE users SET display_name = 'roto' WHERE id = ${roto}`);
  await addProjectMember(project.id, roto, 'admin');
  await seedProjectDocument(project.id, owner, {
    environments: {},
    source: {
      type: 'git',
      git: { repository: REPO, defaultBranch: 'main', branches: ['main'] },
    },
  });
  const connection = await createConnection({
    ownerType: 'instance',
    ownerId: INSTANCE_OWNER_ID,
    provider: 'github',
    displayName: 'Forge GitHub App',
    config: {},
    secrets: { appId: '1', privateKey: 'not-a-real-key', webhookSecret: 'whsec' },
  });
  connectionId = connection.id;
  const recorded = await recordInstallation({
    connectionId,
    installationId: 171606736,
    accountLogin: 'SidCorp-co',
    accountType: 'Organization',
    orgId: project.orgId,
    recordedBy: owner,
    proof: 'oauth',
  });
  expect(recorded.ok).toBe(true);
});

const names = (text: string) => {
  expect(text).toContain(connectionId);
  expect(text).toContain('roto (agent)');
};

describe('a project with no source binding while a connection covers its repository', () => {
  it('the refusal names the connection, its door and the admin agent, the owner last', async () => {
    const message = await resolveSourceHost(project.id).then(
      () => 'resolved',
      (e: Error) => e.message,
    );
    names(message);
    expect(message).toContain(`POST /api/integration-connections/${connectionId}/bindings`);
    expect(message).not.toContain('/api/projects/:id/bindings');
    expect(message.indexOf('roto (agent)')).toBeLessThan(message.indexOf('chuongld'));
    expect(message).toMatch(/organization owner chuongld last/);
  });

  it('the master prompt carries the connection and the agent before the owner', async () => {
    const served = await servedCheckoutOrientation(project.id);
    const text = typeof served === 'string' ? served : JSON.stringify(served);
    names(text);
    expect(text.indexOf('roto (agent)')).toBeLessThan(text.indexOf('chuongld'));
  });

  it("the room agent's project facts carry the same", async () => {
    const room = {
      id: randomUUID(),
      projectId: project.id,
      kind: 'operations',
      scope: 'project',
      bindingId: randomUUID(),
    } as unknown as RoomRow;
    const out = await readProjectFacts(room);
    expect(out.ok).toBe(true);
    const text = JSON.stringify(out);
    expect(text).toContain(connectionId);
    expect(text).toContain('"name":"roto","kind":"agent"');
    expect(text.indexOf('"roto"')).toBeLessThan(text.indexOf('"chuongld"'));
  });

  it('the capability check answers the want with the connection, its door and the agent', async () => {
    const res = await api(
      await userToken(owner),
      'POST',
      `/api/projects/${project.id}/capabilities/check`,
      { want: 'a source repository binding for this project' },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const text = JSON.stringify(res.body);
    names(text);
    expect(text).toContain(`POST /api/integration-connections/${connectionId}/bindings`);
    const counted = await rows<{ kind: string }>(
      sql`SELECT kind FROM capability_held_asks WHERE project_id = ${project.id}`,
    );
    expect(counted.map((r) => r.kind)).toContain('repository');
  });

  it('a connection whose installation is gone is not named', async () => {
    await rows(sql`UPDATE github_app_installations SET state = 'gone'`);
    const message = await resolveSourceHost(project.id).then(
      () => 'resolved',
      (e: Error) => e.message,
    );
    expect(message).not.toContain(connectionId);
    expect(message).toContain('No connection of this organization is recorded as covering');
    expect(message).toContain('roto (agent)');
  });
});
