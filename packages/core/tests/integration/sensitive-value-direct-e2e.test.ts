// ISS-2359 (FB-1769): a sensitive value takes no approval step; the right is the approval and the log the audit.
// @direct-test-of packages/core/src/project-config/variables-service.ts
// @direct-test-of packages/core/src/project-config/variables-read.ts
// @direct-test-of packages/core/src/project-config/variables-proposals.ts
// @direct-test-of packages/core/src/project-config/policy-schema.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { deviceTokenNameFor, workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { db } from '../../src/db/client.js';
import { projectVariableProposals } from '../../src/db/schema-project-variables.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { logger } from '../../src/lib/logger.js';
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
import { underStrict } from '../helpers/project-controls.js';
import { seedProjectDocument } from '../helpers/release-world.js';
import { setTierPolicy } from '../helpers/tier-policy.js';

const world = {
  ownerId: '',
  memberId: '',
  projectId: '',
  box: '',
  boxToken: '',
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
    secret: true,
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

afterEach(() => {
  vi.restoreAllMocks();
});

type Event = {
  act: string;
  key: string;
  environment: string | null;
  actor: string | null;
  credential: string | null;
  at: string;
};

const events = async () =>
  (await ok<{ events: Event[] }>(api(world.owner, 'GET', `${base()}/events`))).events;

const proposalsOf = async () =>
  (await ok<{ proposals: unknown[] }>(api(world.owner, 'GET', `${base()}/proposals`))).proposals;

const planted = {
  key: 'SENDER_PASSWORD',
  value: 'planted-sender-password-for-the-direct-write',
  environment: 'production',
  secret: true,
};

describe('a credential holding env.manage writes a sensitive value directly (c1)', () => {
  it('stores an agent key’s secret on production at once, with no proposal, approval or approveUrl', async () => {
    const created = await add(world.agent, planted);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).not.toHaveProperty('approveUrl');
    expect(created.body).toMatchObject({
      key: planted.key,
      environment: 'production',
      value: null,
    });
    expect(await proposalsOf()).toHaveLength(0);
  });

  it('stores the project master’s secret on any environment it declares, with no owner opt-in, even where its tier policy holds a plain one', async () => {
    const master = await masterOf(world.projectId);
    const open = await add(master.token, { ...planted, key: 'PLAIN_OPEN', secret: false });
    expect(open.status, JSON.stringify(open.body)).toBe(201);
    const held = await setTiers({
      declared: { 'environment:dev': 'development' },
      allows: { production: { configure: 'approval' } },
    });
    expect(held.status, JSON.stringify(held.body)).toBeLessThan(300);
    const created = await add(master.token, { ...planted, key: 'MAILER_TOKEN' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const plain = await add(master.token, { ...planted, key: 'PLAIN_ONE', secret: false });
    expect(codeOf(plain.body)).toBe('TIER_ACT_EXCEEDS');
  });

  it('refuses a caller without the right by name, and writes nothing', async () => {
    const byMember = await add(world.member, planted);
    expect(byMember.status).toBe(403);
    expect(JSON.stringify(byMember.body)).toContain('env.manage');
    const master = await masterOf(world.projectId);
    const strict = await underStrict(world.projectId, world.ownerId, () =>
      add(master.token, planted),
    );
    expect(strict.status).toBe(403);
    expect(JSON.stringify(strict.body)).toContain('env.manage');
    const listed = await ok<{ variables: { key: string }[] }>(api(world.owner, 'GET', base()));
    expect(listed.variables.map((v) => v.key)).not.toContain(planted.key);
  });
});

describe('a credential holding the right reads it directly, and the log is the audit (c2, c4)', () => {
  it('reveals to an agent key, logging the write and the read with who, which credential, which variable and when', async () => {
    const info = vi.spyOn(logger, 'info');
    const created = await ok<{ id: string }>(add(world.agent, planted));
    const read = await api(world.agent, 'POST', `${base()}/${created.id}/reveal`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body).toMatchObject({ key: planted.key, value: planted.value });
    const log = await events();
    for (const act of ['created', 'revealed']) {
      const row = log.find((e) => e.act === act && e.key === planted.key);
      expect(row, `${act} in ${JSON.stringify(log)}`).toMatchObject({
        environment: 'production',
        actor: world.ownerId,
        credential: expect.any(String),
      });
      expect(Number.isNaN(Date.parse(row?.at ?? ''))).toBe(false);
    }
    expect(JSON.stringify(log)).not.toContain(planted.value);
    expect(JSON.stringify(info.mock.calls)).not.toContain(planted.value);
  });

  it('keeps the value out of the issue note and the write’s answer', async () => {
    const issue = await createTestIssue(world.projectId, world.ownerId, 7, {
      status: 'in_progress',
      createdAt: new Date(),
    });
    const created = await add(world.agent, { ...planted, issue: issue.key });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(JSON.stringify(created.body)).not.toContain(planted.value);
    const thread = JSON.stringify(
      await ok(api(world.owner, 'GET', `/api/issues/${issue.id}/comments`)),
    );
    expect(thread).toContain(`Variable ${planted.key} added on environment production`);
    expect(thread).not.toContain(planted.value);
  });
});

describe('the proposal path and the owner opt-in for sensitive values are retired (c3)', () => {
  const proposal = (body: Record<string, unknown>) =>
    api(world.member, 'POST', `${base()}/proposals`, {
      issue: 'ISS-8',
      environment: 'production',
      reason: 'the mailer needs it',
      ...body,
    });

  let issueId = '';
  beforeEach(async () => {
    ({ id: issueId } = await createTestIssue(world.projectId, world.ownerId, 8, {
      status: 'in_progress',
      createdAt: new Date(),
    }));
  });

  it('refuses a proposed secret, a request and a delete of a held secret by name, and still takes a plain one', async () => {
    await ok(add(world.owner, { ...planted, key: 'HELD_SECRET' }));
    for (const body of [
      { act: 'set', key: 'NEW_SECRET', secret: true, value: planted.value },
      { act: 'request', key: 'NEEDED_TOKEN' },
      { act: 'delete', key: 'HELD_SECRET' },
    ]) {
      const res = await proposal(body);
      expect(codeOf(res.body), JSON.stringify(res.body)).toBe('VARIABLE_PROPOSAL_SENSITIVE');
    }
    const placed = await proposal({
      act: 'set',
      key: 'CACHE_TTL',
      secret: false,
      value: '300',
      place: { where: 'the mailer settings' },
    });
    expect(placed.status).toBe(400);
    expect(JSON.stringify(placed.body)).toContain('place');
    const plain = await proposal({ act: 'set', key: 'CACHE_TTL', secret: false, value: '300' });
    expect(plain.status, JSON.stringify(plain.body)).toBe(201);
  });

  it('only rejects a sensitive proposal left from before', async () => {
    const [left] = await db
      .insert(projectVariableProposals)
      .values({
        projectId: world.projectId,
        issueId,
        act: 'request',
        key: 'LEFT_TOKEN',
        environment: 'production',
        reason: 'asked before the ruling',
      })
      .returning();
    const decide = (decision: string) =>
      api(world.owner, 'POST', `${base()}/proposals/${left?.id}/decision`, { decision });
    expect(codeOf((await decide('approve')).body)).toBe('VARIABLE_PROPOSAL_SENSITIVE');
    expect((await decide('reject')).status).toBe(200);
  });

  it('refuses the retired masterWritesSecrets field on the policy', async () => {
    const held = await ok<{ revision: number; document: Record<string, unknown> }>(
      api(world.owner, 'GET', `/api/projects/${world.projectId}/policy`),
    );
    const res = await api(world.owner, 'PUT', `/api/projects/${world.projectId}/policy`, {
      baseRevision: held.revision,
      document: { ...held.document, variables: { masterWritesSecrets: true } },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).toContain('variables');
  });
});

// ISS-2374: canManage answers env.manage alone, so a master that may store a secret read it as "cannot store".
type Writes = {
  as: 'env.manage' | 'master' | null;
  door: string;
  environments: { environment: string | null; secret: string; plain: string }[];
  lacks: { permission: string; detail: string } | null;
};
type Listed = { canManage: boolean; writes: Writes; says: string };

const listAs = (token: string) => ok<Listed>(api(token, 'GET', base()));
const secretOn = (w: Writes, env: string | null) =>
  w.environments.find((e) => e.environment === env)?.secret;

describe('the list tells its caller what it can write, through which door (ISS-2374)', () => {
  it('c1: the project master outside strict reads that it stores a secret on every declared environment, and the route takes it', async () => {
    const master = await masterOf(world.projectId);
    const listed = await listAs(master.token);
    expect(listed.canManage).toBe(false);
    expect(listed.writes).toMatchObject({ as: 'master', lacks: null, door: `POST ${base()}` });
    for (const env of ['stg', 'production', 'dev', 'sandbox', 'live', null]) {
      expect(secretOn(listed.writes, env), String(env)).toBe('write');
    }
    expect(listed.says).toContain('you write a secret or file value');
    const created = await add(master.token, { ...planted, key: 'TEST_SELLER_PASSWORD' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
  });

  it('c1: a holder of env.manage reads every value writable', async () => {
    const listed = await listAs(world.agent);
    expect(listed.writes.as).toBe('env.manage');
    expect(
      listed.writes.environments.every((e) => e.secret === 'write' && e.plain === 'write'),
    ).toBe(true);
  });

  it('c2: a member reads it cannot store a secret, naming env.manage and who grants it, and the write is refused alike', async () => {
    const listed = await listAs(world.member);
    expect(listed.writes.as).toBe(null);
    expect(listed.writes.environments.every((e) => e.secret === 'none')).toBe(true);
    expect(listed.writes.lacks?.permission).toBe('env.manage');
    expect(listed.writes.lacks?.detail).toMatch(/a project admin grants it/i);
    expect(listed.says).toContain('You cannot write a secret or file value here');
    expect((await add(world.member, planted)).status).toBe(403);
  });

  it('c2: the master of a strict project reads it cannot, naming strict, and the write is refused alike', async () => {
    const master = await masterOf(world.projectId);
    const { listed, write } = await underStrict(world.projectId, world.ownerId, async () => ({
      listed: await listAs(master.token),
      write: await add(master.token, planted),
    }));
    expect(listed.writes.as).toBe(null);
    expect(listed.writes.environments.every((e) => e.secret === 'none')).toBe(true);
    expect(listed.writes.lacks?.detail).toContain('strict');
    expect(write.status).toBe(403);
  });
});
