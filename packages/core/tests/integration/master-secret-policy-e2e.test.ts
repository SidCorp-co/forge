/**
 * ISS-2321 c19 (FB-1749): an owner-set project policy field lets the project's master write a secret with no
 * person's approval, recorded with that policy; unset, the master proposes; an agent never sets the field.
 *
 * @direct-test-of packages/core/src/project-config/policy-owner-fields.ts
 * @direct-test-of packages/core/src/project-config/variables-service.ts
 * @direct-test-of packages/core/src/project-config/routes.ts
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { deviceTokenNameFor, workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';
import { setTierPolicy } from '../helpers/tier-policy.js';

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
      dev: { tier: 'production', deploysFrom: 'dev', deployment: { mode: 'external' } },
      sandbox: { tier: 'dev', deploysFrom: 'dev', deployment: { mode: 'external' } },
      live: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
    },
  });
  const declared = await setTiers({ declared: { 'environment:dev': 'development' } });
  expect(declared.status, JSON.stringify(declared.body)).toBeLessThan(300);
});

const setTiers = (policy: Record<string, unknown>) =>
  setTierPolicy(world.owner, world.projectId, policy);

/** A project's own agent account (a member, so it holds project.write) under a box's workspace credential. */
async function masterOf(projectId: string, role: 'member' | 'admin' = 'member') {
  const agent = await createTestUser({ kind: 'agent' });
  await addProjectMember(projectId, agent.id, role);
  await ensureMasterSession({ deviceId: world.box, projectId, name: 'forge-master' });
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

describe("an owner's policy lets the master write a secret with no approval (c19, FB-1749)", () => {
  const policyWith = async (token: string, variables: Record<string, unknown> | undefined) => {
    const held = await ok<{ revision: number; document: Record<string, unknown> }>(
      api(world.owner, 'GET', `/api/projects/${world.projectId}/policy`),
    );
    const { variables: _old, ...rest } = held.document;
    return api(token, 'PUT', `/api/projects/${world.projectId}/policy`, {
      baseRevision: held.revision,
      document: variables ? { ...rest, variables } : rest,
    });
  };
  const secret = {
    key: 'SENDER_PASSWORD',
    value: 'policy-planted-sender-value',
    environment: 'production',
    type: 'secret',
  };

  it('stores the secret at once, recorded as the master with the policy that let it', async () => {
    await ok(policyWith(world.owner, { masterWritesSecrets: true }));
    const master = await masterOf(world.projectId);
    const created = await add(master.token, secret);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const { events } = await ok<{
      events: { act: string; actor: string; agency: string; detail: Record<string, unknown> }[];
    }>(api(world.owner, 'GET', `${base()}/events`));
    const act = events.find((e) => e.act === 'created' && e.actor === master.id);
    expect(act).toMatchObject({
      agency: 'agent',
      detail: { allowedBy: 'policy.variables.masterWritesSecrets' },
    });
    expect(JSON.stringify(events)).not.toContain(secret.value);
  });

  it('still refuses a plain value past the tier, and every write with the field unset', async () => {
    await ok(policyWith(world.owner, { masterWritesSecrets: true }));
    const master = await masterOf(world.projectId);
    const plain = await add(master.token, {
      ...secret,
      key: 'PLAIN_ONE',
      type: 'plain',
      value: 'plain',
    });
    expect(codeOf(plain.body)).toBe('TIER_ACT_EXCEEDS');
    await ok(policyWith(world.owner, undefined));
    const unset = await add(master.token, secret);
    expect(codeOf(unset.body)).toBe('TIER_ACT_EXCEEDS');
  });

  it('refuses the master setting the field for itself, by name, even holding project.admin', async () => {
    const master = await masterOf(world.projectId, 'admin');
    const res = await policyWith(master.token, { masterWritesSecrets: true });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).toContain('POLICY_FIELD_OWNER_SET');
    const held = await ok<{ document: Record<string, unknown> }>(
      api(world.owner, 'GET', `/api/projects/${world.projectId}/policy`),
    );
    expect(held.document.variables).toBeUndefined();
  });
});
