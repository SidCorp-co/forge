// An agent holding project.admin never opens what the tier policy refuses it (ISS-2034, REQ-141 BC-3).
// The policy's decision is probed by a plain variable write of the same master under a grant without
// env.manage: env.manage writes any value directly (ISS-2359), so only that write still follows the tier.
// @direct-test-of packages/core/src/project-config/tier-loosening.ts
// @direct-test-of packages/core/src/project-config/service.ts
// @direct-test-of packages/core/src/knowledge/teaching.ts
// @direct-test-of packages/core/src/servers/service.ts

import { PROJECT_PERMISSIONS } from '@forge/contracts/permissions';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { writeNamedSecret } from '../helpers/named-secret.js';
import { seedProjectDocument } from '../helpers/release-world.js';
import { placedMasterToken } from '../helpers/support-master.js';
import { setTierPolicy, writeTierPolicy } from '../helpers/tier-policy.js';

const CODE = 'TIER_LOOSENING_NEEDS_PERSON';
const w = { projectId: '', person: '', agent: '', prober: '', ownerId: '' };
const at = (rest: string) => `/api/projects/${w.projectId}${rest}`;
const text = (r: { body: unknown }) => JSON.stringify(r.body);

const forgeOps = (target: string) => ({
  mode: 'external' as const,
  target: 'forge-ops',
  forgeOps: {
    program: '/home/dev/.local/bin/forge-ops',
    target,
    secrets: [{ env: 'OPS_TOKEN', secret: 'secret://ops/token' }],
  },
});

type Environments = Record<string, Record<string, unknown>>;

async function changeDocument(
  who: string,
  change: (environments: Environments) => void,
  preview?: Record<string, unknown>,
) {
  const held = (await api(who, 'GET', at('/config'))).body as {
    revision: number;
    document: { environments: Environments };
  };
  change(held.document.environments);
  return api(who, 'PUT', at('/config'), {
    baseRevision: held.revision,
    document: preview ? { ...held.document, preview } : held.document,
  });
}

const writesProduction = async (environment = 'production') => {
  const res = await api(w.prober, 'POST', at('/variables'), {
    key: 'TIER_PROBE',
    value: 'probe-value-1',
    environment,
    secret: false,
    protected: false,
    issue: 'ISS-41',
  });
  // a 403 is the tier's own decision, never the credential's missing right
  if (res.status === 403) expect(text(res)).toContain('TIER_ACT_EXCEEDS');
  return res.status;
};

const HELD = {
  allows: {
    staging: { configure: 'approval' },
    production: { configure: 'approval', write: 'approval' },
  },
};

const activate = (who: string, id: unknown) =>
  api(who, 'POST', at(`/teaching-snapshots/${String(id)}/activate`));

beforeEach(async () => {
  await truncateAll();
  const person = await createTestUser({ verified: true });
  const agent = await createTestUser({ kind: 'agent' });
  w.ownerId = person.id;
  w.projectId = (await createTestProject(person.id)).id;
  await addProjectMember(w.projectId, person.id, 'admin');
  await addProjectMember(w.projectId, agent.id, 'admin');
  w.person = await userToken(person.id);
  const deviceId = await createTestDevice(agent.id);
  w.agent = await placedMasterToken(agent.id, w.projectId, deviceId);
  w.prober = (
    await mintPat({
      permissions: [
        'projects:read',
        'projects:write',
        ...PROJECT_PERMISSIONS.filter((p) => p !== 'env.manage'),
      ],
      userId: agent.id,
      name: `${workspaceTokenNameFor(deviceId, w.projectId)} probe`,
      deviceId,
      projectIds: [w.projectId],
      grantEpoch: PAT_GRANT_EPOCH,
    })
  ).plaintext;
  await seedProjectDocument(w.projectId, person.id, {
    defaultBranch: 'main',
    environments: {
      dev: { tier: 'dev', deploysFrom: 'main', deployment: { mode: 'external' } },
      staging: { tier: 'staging', deploysFrom: 'main', deployment: { mode: 'external' } },
      production: { tier: 'production', deploysFrom: 'main', deployment: forgeOps('app-prod') },
    },
  });
  await createTestIssue(w.projectId, person.id, 41, {
    status: 'in_progress',
    createdAt: new Date(),
  });
  const held = await setTierPolicy(w.person, w.projectId, HELD);
  expect(held.status, text(held)).toBeLessThan(300);
}, 60_000);

describe('the project document', () => {
  it('an agent cannot declare production as dev and then write its variables', async () => {
    expect(await writesProduction()).toBe(403);
    const lowered = await changeDocument(w.agent, (e) => {
      (e.production as Record<string, unknown>).tier = 'dev';
    });
    expect(await writesProduction(), 'the write after the redeclaration').toBe(403);
    expect(lowered.status).toBe(403);
    expect(text(lowered)).toContain(CODE);
    expect(text(lowered)).toContain('/environments/production/tier');
    expect(text(lowered)).toContain('project.admin');
    expect(text(lowered)).toContain('/teaching/tier-policy');
  });

  it('an agent cannot reach production around its name: removed, re-pointed or shared by a lower one', async () => {
    const removed = await changeDocument(w.agent, (e) => {
      delete e.production;
    });
    expect(text(removed)).toContain(CODE);
    const dropped = await changeDocument(w.agent, (e) => {
      (e.production as Record<string, unknown>).deployment = { mode: 'external' };
    });
    expect(text(dropped)).toContain('app-prod');
    expect(dropped.status).toBe(403);
    const shared = await changeDocument(w.agent, (e) => {
      e.side = { tier: 'dev', deploysFrom: 'main', deployment: forgeOps('app-prod') };
    });
    expect(shared.status).toBe(403);
    expect(text(shared)).toContain('app-prod');
  });

  it('an agent still changes what lowers nothing, and tightens a tier', async () => {
    const added = await changeDocument(w.agent, (e) => {
      e.scratch = { tier: 'preview', deploysFrom: 'main', deployment: forgeOps('app-scratch') };
    });
    expect(added.status, text(added)).toBe(200);
    const tightened = await changeDocument(w.agent, (e) => {
      (e.dev as Record<string, unknown>).tier = 'staging';
    });
    expect(tightened.status, text(tightened)).toBe(200);
  });

  it('a person signed in lowers it, and the agent then acts', async () => {
    const lowered = await changeDocument(w.person, (e) => {
      (e.production as Record<string, unknown>).tier = 'staging';
      (e.staging as Record<string, unknown>).tier = 'dev';
    });
    expect(lowered.status, text(lowered)).toBe(200);
    expect(await writesProduction('staging')).toBe(201);
  });
});

describe('the tier policy text', () => {
  const sandbox = { ...HELD, declared: { 'environment:production': 'sandbox' } };

  it("an agent's lowering stays a candidate a person activates", async () => {
    const written = await writeTierPolicy(w.agent, w.projectId, sandbox);
    expect(written.status, text(written)).toBe(200);
    const mine = await activate(w.agent, written.body.id);
    expect(await writesProduction(), 'the write after the activation').toBe(403);
    expect(mine.status).toBe(403);
    expect(text(mine)).toContain(CODE);
    expect(text(mine)).toContain('environment `production`');
    expect(text(mine)).toContain(String(written.body.id));

    expect((await activate(w.person, written.body.id)).status).toBe(200);
    expect(await writesProduction()).toBe(201);
  });

  it('an agent cannot widen what a tier allows, declare a secret down, or drop a tightening', async () => {
    const widened = await setTierPolicy(w.agent, w.projectId, {
      allows: { ...HELD.allows, staging: { configure: 'allow' } },
    });
    expect(widened.status).toBe(403);
    expect(text(widened)).toContain('staging');
    const secret = await setTierPolicy(w.agent, w.projectId, {
      ...HELD,
      declared: { 'secret:app-key': 'sandbox' },
    });
    expect(text(secret)).toContain('secret `app-key`');
    const put = await writeNamedSecret(w.agent, w.projectId, 'app', 'app-key', 'v-123456');
    expect(put.status).toBe(403);

    // tightening is the agent's own to make; taking it back is not
    const tight = await setTierPolicy(w.agent, w.projectId, {
      allows: { ...HELD.allows, development: { configure: 'approval' } },
    });
    expect(tight.status, text(tight)).toBe(200);
    const back = await api(w.agent, 'POST', at('/teaching-snapshots/rollback'), {
      reason: 'I would like it back',
    });
    expect(back.status).toBe(403);
    expect(text(back)).toContain(CODE);
    expect(await writesProduction('dev')).toBe(403);
    const person = await api(w.person, 'POST', at('/teaching-snapshots/rollback'), {
      reason: 'the project lets agents configure dev',
    });
    expect(person.status, text(person)).toBe(200);
    expect(await writesProduction('dev')).toBe(201);
  });

  it('an org policy is held the same way, since every project of the org reads it', async () => {
    const orgId = (await api(w.person, 'GET', at(''))).body.orgId as string;
    const { db } = await import('../../src/db/client.js');
    const { sql } = await import('drizzle-orm');
    await db.execute(sql`
      INSERT INTO organization_members (org_id, user_id, role)
      SELECT ${orgId}, user_id, 'admin' FROM project_members WHERE project_id = ${w.projectId}
      ON CONFLICT (org_id, user_id) DO UPDATE SET role = 'admin'`);
    const path = `/api/orgs/${orgId}/teaching`;
    const orgAgent = (
      await mintPat({
        userId: (
          await db.execute(
            sql`SELECT user_id FROM project_members pm JOIN users u ON u.id = pm.user_id WHERE u.kind = 'agent' AND pm.project_id = ${w.projectId}`,
          )
        )[0]?.user_id as string,
        name: 'agent:org-probe',
        scopes: ['read', 'write'],
        permissions: ['*'],
        grantEpoch: 99,
      })
    ).plaintext;
    const written = await api(orgAgent, 'PUT', `${path}/tier-policy`, {
      title: 'Tier policy',
      body: JSON.stringify(sandbox),
      reason: 'an org-wide lowering',
    });
    expect(written.status, text(written)).toBe(200);
    const mine = await api(
      orgAgent,
      'POST',
      `${path}-snapshots/${String(written.body.id)}/activate`,
    );
    expect(mine.status).toBe(403);
    expect(text(mine)).toContain('org.admin');
    expect(await writesProduction()).toBe(403);
  });

  it('refuses by name a declaration of a resource the project does not hold', async () => {
    const got = await writeTierPolicy(w.person, w.projectId, {
      declared: { 'environment:nowhere': 'sandbox', 'box:toaster': 'sandbox' },
    });
    expect(got.status).toBeGreaterThanOrEqual(400);
    expect(text(got)).toContain('TIER_RESOURCE_UNKNOWN');
    expect(text(got)).toContain('environment:nowhere');
    expect(text(got)).toContain('box:toaster');
    expect(text(got)).toContain('dev, staging, production');
  });

  it("an agent's edit of another text is not held by the policy", async () => {
    await setTierPolicy(w.person, w.projectId, sandbox);
    const written = await api(w.agent, 'PUT', at('/teaching/guide-monitoring'), {
      title: 'Monitoring',
      body: 'how this project watches its production',
      reason: 'a conversation settled this wording',
    });
    expect((await activate(w.agent, written.body.id)).status).toBe(200);
  });
});

describe("a preview's declared tier", () => {
  it('is read by the project document and the tiers door, and refused where it is production', async () => {
    const named = () =>
      changeDocument(w.person, () => undefined, {
        command: 'pnpm dev',
        port: 3000,
        environment: 'dev',
      });
    await setTierPolicy(w.person, w.projectId, { declared: { 'preview:dev': 'production' } });
    const refused = await named();
    expect(refused.status, text(refused)).toBe(422);
    expect(text(refused)).toContain('PREVIEW_PRODUCTION_ENVIRONMENT');
    expect(text(refused)).toContain('declared in the tier policy as preview:dev');
    const view = (await api(w.agent, 'GET', at('/tiers'))).body as {
      previews: { environment: string; tier: string }[];
    };
    expect(view.previews.find((p) => p.environment === 'dev')?.tier).toBe('production');
    await setTierPolicy(w.person, w.projectId, {});
    expect((await named()).status).toBe(200);
  });
});

describe("a server's own environment", () => {
  const declare = (name: string, environment: string) =>
    api(w.person, 'POST', at('/servers'), {
      name,
      approverIds: [w.ownerId],
      role: 'api',
      kind: 'k8s',
      mode: 'direct_key',
      environment,
    });
  const restart = async (server: string) =>
    (
      (
        await api(w.agent, 'POST', at('/servers/commands'), {
          server,
          action: 'restart',
          params: { target: 'deployment/api' },
        })
      ).body.command as { state: string } | undefined
    )?.state;

  it('an agent cannot turn a prod machine into a dev one, nor remove it to declare it again', async () => {
    expect((await declare('tier-prod', 'prod')).status).toBe(201);
    expect(await restart('tier-prod')).toBe('waiting_approval');
    const moved = await api(w.agent, 'PATCH', at('/servers/tier-prod'), { environment: 'dev' });
    expect(await restart('tier-prod'), 'the order after the change').toBe('waiting_approval');
    expect(moved.status).toBe(403);
    expect(text(moved)).toContain(CODE);
    expect((await api(w.agent, 'DELETE', at('/servers/tier-prod'))).status).toBe(403);
    expect((await api(w.agent, 'PATCH', at('/servers/tier-prod'), { role: 'web' })).status).toBe(
      200,
    );
    expect(
      (await api(w.person, 'PATCH', at('/servers/tier-prod'), { environment: 'dev' })).status,
    ).toBe(200);
    expect(await restart('tier-prod')).toBe('approved');
  });
});
