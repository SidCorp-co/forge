/**
 * The project's master writes the variables of its own dev environment directly (ISS-1831, REQ-129
 * BC-1; owner ruling 2026-12-15), through the one variables door and nowhere else: production, other
 * tiers, the every-environment scope, another project and an agent that does not write the project
 * stay refused by name.
 *
 * @direct-test-of packages/core/src/project-config/variables-service.ts
 * @direct-test-of packages/core/src/project-config/variables-routes.ts
 * @direct-test-of packages/core/src/permissions/master-acts.ts
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { deviceTokenNameFor, workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const world = {
  ownerId: '',
  memberId: '',
  projectId: '',
  box: '',
  boxToken: '',
  /** The box's credential bound to this project: an agent's, as a master's pane holds it. */
  agent: '',
  owner: '',
  member: '',
};

const codeOf = (body: unknown): string | undefined => {
  const b = body as { code?: string; error?: { code?: string } };
  return b.error?.code ?? b.code;
};

async function ok<T = Record<string, unknown>>(r: Promise<{ status: number; body: unknown }>) {
  const res = await r;
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body as T;
}

const base = () => `/api/projects/${world.projectId}/variables`;

interface Listed {
  variables: {
    id: string;
    key: string;
    environment: string | null;
    type: string;
    value: string | null;
    fingerprint: string;
    version: number;
  }[];
  canManage: boolean;
}

function add(token: string, body: Record<string, unknown>) {
  return api(token, 'POST', base(), {
    environment: null,
    type: 'secret',
    protected: false,
    ...body,
  });
}

beforeEach(async () => {
  await truncateAll();
  world.ownerId = (await createTestUser({ verified: true })).id;
  world.memberId = (await createTestUser({ verified: true })).id;
  world.projectId = (await createTestProject(world.ownerId)).id;
  await addProjectMember(world.projectId, world.ownerId, 'admin');
  await addProjectMember(world.projectId, world.memberId, 'member');
  world.owner = await userToken(world.ownerId);
  world.member = await userToken(world.memberId);
  world.box = await createTestDevice(world.ownerId);
  await bindTestRunner(world.projectId, world.box);
  world.boxToken = (
    await mintPat({
      userId: world.ownerId,
      name: deviceTokenNameFor(world.box),
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [],
      onBehalfOf: world.ownerId,
      deviceId: world.box,
    })
  ).plaintext;
  world.agent = (
    await mintPat({
      userId: world.ownerId,
      name: workspaceTokenNameFor(world.box, world.projectId),
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [world.projectId],
      deviceId: world.box,
    })
  ).plaintext;
  await seedProjectDocument(world.projectId, world.ownerId, {
    defaultBranch: 'main',
    promotions: [{ from: 'release/stg', to: 'main', via: 'merge' }],
    environments: {
      stg: {
        tier: 'staging',
        deploysFrom: 'release/stg',
        deployment: { mode: 'external' },
        testing: 'stg',
      },
      production: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
      // forge-dev's shape: the environment named dev is declared tier production (ISS-1831)
      dev: { tier: 'production', deploysFrom: 'dev', deployment: { mode: 'external' } },
      sandbox: { tier: 'dev', deploysFrom: 'dev', deployment: { mode: 'external' } },
      live: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
    },
  });
});

/** A project's own agent account (a member, so it holds project.write) under a box's workspace credential. */
async function masterOf(projectId: string, role: 'member' | 'viewer' = 'member') {
  const agent = await createTestUser({ kind: 'agent' });
  await addProjectMember(projectId, agent.id, role);
  const token = (
    await mintPat({
      userId: agent.id,
      name: workspaceTokenNameFor(world.box, projectId),
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [projectId],
      deviceId: world.box,
    })
  ).plaintext;
  return { id: agent.id, token };
}

describe("the project's master writes its own dev environment directly (ISS-1831, REQ-129 BC-1)", () => {
  it('adds, changes and deletes a dev-scoped variable through the one door, audited as an agent', async () => {
    const master = await masterOf(world.projectId);
    const created = await ok<{ id: string; version: number }>(
      add(master.token, { key: 'DEV_FLAG', value: 'first-dev-value', environment: 'dev' }),
    );
    const changed = await ok<{ version: number }>(
      api(master.token, 'PUT', `${base()}/${created.id}`, {
        baseVersion: created.version,
        value: 'second-dev-value',
      }),
    );
    await ok(api(master.token, 'DELETE', `${base()}/${created.id}?baseVersion=${changed.version}`));
    const { events } = await ok<{
      events: { act: string; actor: string; agency: string; environment: string | null }[];
    }>(api(world.owner, 'GET', `${base()}/events`));
    const acts = events.filter((e) => e.actor === master.id);
    expect(acts.map((e) => e.act).sort()).toEqual(['created', 'deleted', 'updated']);
    expect(acts.every((e) => e.agency === 'agent' && e.environment === 'dev')).toBe(true);
    expect(JSON.stringify(events)).not.toContain('first-dev-value');
  });

  it('writes a tier-dev environment of another name directly too', async () => {
    const master = await masterOf(world.projectId);
    await ok(
      add(master.token, { key: 'SANDBOX_FLAG', value: 'sandbox-value', environment: 'sandbox' }),
    );
  });

  it('refuses it a production, staging or every-environment write, naming the tier and the proposal route', async () => {
    const master = await masterOf(world.projectId);
    for (const environment of ['production', 'live', 'stg', null]) {
      const res = await add(master.token, { key: 'NOPE', value: 'nope-value-1', environment });
      expect(res.status, String(environment)).toBe(403);
      expect(codeOf(res.body)).toBe('VARIABLE_AGENT_PROPOSES');
      expect(JSON.stringify(res.body)).toContain('whose tier is dev or that is named `dev`');
      expect(JSON.stringify(res.body)).toContain('/variables/proposals');
    }
    const held = await ok<{ id: string; version: number }>(
      add(world.owner, { key: 'PROD_KEY', value: 'prod-value-1', environment: 'production' }),
    );
    const put = await api(master.token, 'PUT', `${base()}/${held.id}`, {
      baseVersion: held.version,
      value: 'swapped-value',
    });
    expect(codeOf(put.body)).toBe('VARIABLE_AGENT_PROPOSES');
    const del = await api(
      master.token,
      'DELETE',
      `${base()}/${held.id}?baseVersion=${held.version}`,
    );
    expect(codeOf(del.body)).toBe('VARIABLE_AGENT_PROPOSES');
    expect((await ok<Listed>(api(world.owner, 'GET', base()))).variables).toHaveLength(1);
  });

  it('answers the proposal its refusal advises, and a master decides none (it holds no env.manage)', async () => {
    const master = await masterOf(world.projectId);
    await createTestIssue(world.projectId, world.ownerId, 31, {
      status: 'in_progress',
      createdAt: new Date(),
    });
    const proposal = await ok<{ id: string; status: string }>(
      api(master.token, 'POST', `${base()}/proposals`, {
        issue: 'ISS-31',
        act: 'set',
        key: 'S3_BUCKET',
        environment: 'production',
        type: 'plain',
        value: 'prod-bucket',
        reason: 'ISS-31 reads its uploads from the production bucket',
      }),
    );
    expect(proposal.status).toBe('proposed');
    const own = await api(master.token, 'POST', `${base()}/proposals/${proposal.id}/decision`, {
      decision: 'approve',
      reason: 'self approval',
    });
    expect(codeOf(own.body)).toBe('PERMISSION_FORBIDDEN');
  });

  it("refuses another project's variables, and an agent that does not write the project", async () => {
    const other = (await createTestProject(world.ownerId)).id;
    await addProjectMember(other, world.ownerId, 'admin');
    const master = await masterOf(world.projectId);
    const across = await api(master.token, 'POST', `/api/projects/${other}/variables`, {
      key: 'X_KEY',
      value: 'x-value-123',
      environment: null,
      type: 'secret',
      protected: false,
    });
    expect(across.status).toBeGreaterThanOrEqual(400);
    expect(
      (await ok<Listed>(api(world.owner, 'GET', `/api/projects/${other}/variables`))).variables,
    ).toHaveLength(0);

    const reader = await masterOf(world.projectId, 'viewer');
    const res = await add(reader.token, {
      key: 'DEV_FLAG',
      value: 'dev-value-1',
      environment: 'dev',
    });
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain('project.write');
    expect((await ok<Listed>(api(world.owner, 'GET', base()))).variables).toHaveLength(0);
  });
});

describe('a direct write names its issue, and an undeclared environment is unknown (ISS-1831)', () => {
  it('records a direct write on the issue it names: the history row and a note on the issue, no value in either', async () => {
    const master = await masterOf(world.projectId);
    const issue = await createTestIssue(world.projectId, world.ownerId, 41, {
      status: 'in_progress',
      createdAt: new Date(),
    });
    const created = await ok<{ id: string; version: number }>(
      add(master.token, {
        key: 'DEV_TOKEN',
        value: 'dev-secret-value-41',
        environment: 'dev',
        issue: 'ISS-41',
      }),
    );
    await ok(
      api(master.token, 'PUT', `${base()}/${created.id}`, {
        baseVersion: created.version,
        value: 'dev-secret-value-42',
        issue: 'ISS-41',
      }),
    );
    const { events } = await ok<{ events: { act: string; detail: { issue?: string } }[] }>(
      api(world.owner, 'GET', `${base()}/events`),
    );
    expect(
      events
        .filter((e) => e.detail.issue === issue.id)
        .map((e) => e.act)
        .sort(),
    ).toEqual(['created', 'updated']);
    const thread = JSON.stringify(
      await ok(api(world.owner, 'GET', `/api/issues/${issue.id}/comments`)),
    );
    expect(thread).toContain('Variable DEV_TOKEN added on environment dev');
    expect(thread).toContain('Variable DEV_TOKEN changed on environment dev');
    expect(thread).not.toContain('dev-secret-value');
  });

  it('refuses an issue the project does not hold by name, writing nothing', async () => {
    const master = await masterOf(world.projectId);
    const res = await add(master.token, {
      key: 'DEV_TOKEN',
      value: 'dev-secret-value-9',
      environment: 'dev',
      issue: 'ISS-9999',
    });
    expect(codeOf(res.body)).toBe('VARIABLE_PROPOSAL_ISSUE_UNKNOWN');
    expect((await ok<Listed>(api(world.owner, 'GET', base()))).variables).toHaveLength(0);
  });

  it('says an undeclared environment is not declared, rather than advising a proposal', async () => {
    const master = await masterOf(world.projectId);
    const res = await add(master.token, {
      key: 'NOPE',
      value: 'nope-value-1',
      environment: 'prod',
    });
    expect(codeOf(res.body)).toBe('VARIABLE_ENVIRONMENT_UNKNOWN');
    expect(JSON.stringify(res.body)).toContain('there is no such environment');
  });

  it('tells the master on the list read that it writes its dev environment directly', async () => {
    const master = await masterOf(world.projectId);
    const listed = await ok<{ says: string }>(api(master.token, 'GET', base()));
    expect(listed.says).toContain(
      "project's own master writes the variables of its dev environment",
    );
    expect(listed.says).toContain('issue');
  });
});
