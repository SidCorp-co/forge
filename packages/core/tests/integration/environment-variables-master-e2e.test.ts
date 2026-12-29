/**
 * The project's master writes the variables of its own dev environment directly (ISS-1831, REQ-129
 * BC-1; owner ruling 2026-12-15), through the one variables door: production, other tiers, the every-
 * environment scope, another project and an agent that does not write the project stay refused.
 *
 * @direct-test-of packages/core/src/project-config/variables-service.ts
 * @direct-test-of packages/core/src/project-config/variables-routes.ts
 * @direct-test-of packages/core/src/permissions/master-acts.ts
 * @direct-test-of packages/core/src/project-config/tiers.ts
 * @direct-test-of packages/core/src/project-config/service.ts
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
  createTestIssue,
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
async function masterOf(projectId: string, role: 'member' | 'viewer' | 'admin' = 'member') {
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
      expect(codeOf(res.body)).toBe('TIER_ACT_EXCEEDS');
      const text = JSON.stringify(res.body);
      expect(text).toContain(environment === null ? 'every environment' : `\`${environment}\``);
      expect(text).toContain('tier');
      expect(text).toContain('`configure`');
      expect(text).toContain('env.manage');
      expect(text).toContain('/variables/proposals');
    }
    const held = await ok<{ id: string; version: number }>(
      add(world.owner, { key: 'PROD_KEY', value: 'prod-value-1', environment: 'production' }),
    );
    const put = await api(master.token, 'PUT', `${base()}/${held.id}`, {
      baseVersion: held.version,
      value: 'swapped-value',
    });
    expect(codeOf(put.body)).toBe('TIER_ACT_EXCEEDS');
    const del = await api(
      master.token,
      'DELETE',
      `${base()}/${held.id}?baseVersion=${held.version}`,
    );
    expect(codeOf(del.body)).toBe('TIER_ACT_EXCEEDS');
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

describe("a project's tier policy decides what its master writes (ISS-2034, ISS-2035, REQ-141)", () => {
  it('reads an undeclared environment as the strictest tier: its name grants nothing', async () => {
    expect((await setTiers({})).status).toBeLessThan(300);
    const master = await masterOf(world.projectId);
    const res = await add(master.token, {
      key: 'DEV_FLAG',
      value: 'dev-value-1',
      environment: 'dev',
    });
    expect(res.status).toBe(403);
    expect(codeOf(res.body)).toBe('TIER_ACT_EXCEEDS');
    expect(JSON.stringify(res.body)).toContain('production tier');
  });

  it('lets a project widen a tier inside the boundary, and the write goes through with no release', async () => {
    const master = await masterOf(world.projectId);
    const first = await add(master.token, {
      key: 'A_KEY',
      value: 'a-value-123',
      environment: 'stg',
    });
    expect(first.status).toBe(403);
    const set = await setTiers({
      declared: { 'environment:dev': 'development' },
      allows: { staging: { configure: 'allow' } },
    });
    expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
    await ok(add(master.token, { key: 'A_KEY', value: 'a-value-123', environment: 'stg' }));
  });

  it('is read through the tiers door by the master: what each environment is and what each tier allows', async () => {
    const master = await masterOf(world.projectId);
    const view = await ok<{
      environments: { name: string; tier: string }[];
      allows: Record<string, Record<string, string>>;
      boundary: Record<string, Record<string, string>>;
    }>(api(master.token, 'GET', `/api/projects/${world.projectId}/tiers`));
    const tierOf = (n: string) => view.environments.find((e) => e.name === n)?.tier;
    expect([tierOf('dev'), tierOf('stg'), tierOf('sandbox'), tierOf('production')]).toEqual([
      'development',
      'staging',
      'development',
      'production',
    ]);
    expect(view.allows.production?.configure).toBe('approval');
    expect(view.boundary.production?.write).toBe('approval');
  });

  it('lets a project close a tier: a refuse offers no proposal route', async () => {
    const master = await masterOf(world.projectId);
    const set = await setTiers({
      declared: { 'environment:dev': 'development' },
      allows: { production: { configure: 'refuse' } },
    });
    expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
    const res = await add(master.token, {
      key: 'NOPE',
      value: 'nope-value-1',
      environment: 'production',
    });
    expect(codeOf(res.body)).toBe('TIER_ACT_EXCEEDS');
    expect(JSON.stringify(res.body)).toContain('`refuse`');
    expect(JSON.stringify(res.body)).not.toContain('/variables/proposals');
  });

  it('rejects a setting past the boundary or against another, and the previous policy stays in use', async () => {
    const before = await ok(api(world.owner, 'GET', `/api/projects/${world.projectId}/tiers`));
    const past = await setTiers({ allows: { production: { configure: 'allow' } } });
    expect(past.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(past.body)).toContain('TIER_ALLOW_EXCEEDS_BOUNDARY');
    const against = await setTiers({ allows: { development: { write: 'approval' } } });
    expect(against.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(against.body)).toContain('TIER_ALLOW_CONTRADICTS');
    const unknownTier = await setTiers({ allows: { qa: { write: 'allow' } } });
    expect(unknownTier.status).toBeGreaterThanOrEqual(400);
    const after = await ok(api(world.owner, 'GET', `/api/projects/${world.projectId}/tiers`));
    expect(after).toEqual(before);
    const master = await masterOf(world.projectId);
    await ok(add(master.token, { key: 'DEV_FLAG', value: 'dev-value-1', environment: 'dev' }));
  });
});

describe('a tier policy edit is a version that can be read and put back (ISS-2035, REQ-140 BC-1)', () => {
  type Snapshot = { id: string; state: string; reason: string };
  const history = async () =>
    (
      await ok<{ snapshots: Snapshot[] }>(
        api(world.owner, 'GET', `/api/projects/${world.projectId}/teaching`),
      )
    ).snapshots;
  const bodyAt = async (id: string) => {
    const held = await ok<{ entries: { slug: string; body: string }[] }>(
      api(world.owner, 'GET', `/api/projects/${world.projectId}/teaching-snapshots/${id}`),
    );
    return JSON.parse(held.entries.find((e) => e.slug === 'tier-policy')?.body ?? 'null');
  };
  const stagingWrite = async (key: string) => {
    const master = await masterOf(world.projectId);
    return (await add(master.token, { key, value: 'value-12345', environment: 'stg' })).status;
  };
  const WIDER = {
    declared: { 'environment:dev': 'development' },
    allows: { staging: { configure: 'allow' } },
  };

  it('reads the earlier edit back, and a rollback puts it in force for the very next act', async () => {
    expect((await setTiers(WIDER)).status).toBe(200);
    expect(await stagingWrite('ONE_KEY')).toBeLessThan(300);
    expect((await setTiers({ declared: WIDER.declared })).status).toBe(200);
    expect(await stagingWrite('TWO_KEY')).toBe(403);

    const [now, before] = await history();
    expect([now?.state, before?.state]).toEqual(['active', 'superseded']);
    expect(await bodyAt(before?.id ?? '')).toEqual(WIDER);

    const back = await ok<{ id: string; state: string }>(
      api(world.owner, 'POST', `/api/projects/${world.projectId}/teaching-snapshots/rollback`, {
        reason: 'staging needs the wider line',
      }),
    );
    expect(back).toMatchObject({ id: before?.id, state: 'active' });
    expect(await stagingWrite('TWO_KEY')).toBeLessThan(300);
    const view = await ok<{ policy: unknown }>(
      api(world.owner, 'GET', `/api/projects/${world.projectId}/tiers`),
    );
    expect(view.policy).toMatchObject({ from: 'project', snapshotId: before?.id });
  });

  it('changes nothing until it is activated, and refuses one built on a set no longer active', async () => {
    const written = await api(
      world.owner,
      'PUT',
      `/api/projects/${world.projectId}/teaching/tier-policy`,
      { title: 'Tier policy', body: JSON.stringify(WIDER), reason: 'wider staging' },
    );
    expect(written.body).toMatchObject({ state: 'candidate' });
    expect(await stagingWrite('A_KEY')).toBe(403);
    expect((await setTiers({ declared: WIDER.declared })).status).toBe(200);
    const stale = await api(
      world.owner,
      'POST',
      `/api/projects/${world.projectId}/teaching-snapshots/${written.body.id}/activate`,
    );
    expect(codeOf(stale.body)).toBe('TEACHING_CANDIDATE_STALE');
  });

  it('is refused by name on the policy document, which overwrote it with no way back', async () => {
    const held = await ok<{ revision: number | null; document: Record<string, unknown> | null }>(
      api(world.owner, 'GET', `/api/projects/${world.projectId}/policy`),
    );
    const res = await api(world.owner, 'PUT', `/api/projects/${world.projectId}/policy`, {
      baseRevision: held.revision,
      document: { ...(held.document ?? { version: 1 }), tiers: WIDER },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).toContain('TIERS_ACTIVATED_THROUGH_THEIR_DOOR');
    expect(JSON.stringify(res.body)).toContain('teaching/tier-policy');
  });

  it('names each fault of a body that is no policy at its path', async () => {
    const put = (body: string) =>
      api(world.owner, 'PUT', `/api/projects/${world.projectId}/teaching/tier-policy`, {
        title: 'Tier policy',
        body,
        reason: 'x',
      });
    const prose = await put('staging may write');
    expect(JSON.stringify(prose.body)).toContain('TIER_POLICY_MALFORMED');
    const key = await put(JSON.stringify({ allow: {} }));
    expect(JSON.stringify(key.body)).toContain('/body/allow');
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
      "project's own master writes the variables of an environment whose tier its policy lets an agent configure",
    );
    expect(listed.says).toContain('issue');
  });
});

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
