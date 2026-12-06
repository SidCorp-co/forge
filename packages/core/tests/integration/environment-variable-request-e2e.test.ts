/**
 * An agent that needs a credential it holds no value for requests it by name, and the person
 * granting it gives the value on approving (REQ-122 BC-8, ISS-1635); the grant is audited.
 *
 * @direct-test-of packages/core/src/project-config/variables-proposals.ts
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const world = { ownerId: '', projectId: '', agent: '', owner: '' };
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

beforeEach(async () => {
  await truncateAll();
  world.ownerId = (await createTestUser({ verified: true })).id;
  world.projectId = (await createTestProject(world.ownerId)).id;
  await addProjectMember(world.projectId, world.ownerId, 'admin');
  world.owner = await userToken(world.ownerId);
  const box = await createTestDevice(world.ownerId);
  await bindTestRunner(world.projectId, box);
  world.agent = (
    await mintPat({
      userId: world.ownerId,
      name: workspaceTokenNameFor(box, world.projectId),
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [world.projectId],
      deviceId: box,
    })
  ).plaintext;
  await seedProjectDocument(world.projectId, world.ownerId, {
    defaultBranch: 'main',
    environments: {
      stg: {
        tier: 'staging',
        deploysFrom: 'release/stg',
        deployment: { mode: 'external' },
      },
    },
  });
});

describe('a credential is requested by name and granted by a person (BC-8)', () => {
  it('grants a credential an agent requested by name: no value from the agent, the value from the approver, the grant audited', async () => {
    await createTestIssue(world.projectId, world.ownerId, 13, {
      status: 'in_progress',
      createdAt: new Date(),
    });
    const asked = {
      issue: 'ISS-13',
      act: 'request',
      key: 'TEST_LOGIN',
      environment: 'stg',
      reason: 'ISS-13 signs in at stg to walk its criteria',
    };
    const withValue = await api(world.agent, 'POST', `${base()}/proposals`, {
      ...asked,
      type: 'secret',
      value: 'guessed',
    });
    expect(codeOf(withValue.body)).toBe('VARIABLE_PROPOSAL_SHAPE');
    const request = await ok<{ id: string; fingerprint: string | null }>(
      api(world.agent, 'POST', `${base()}/proposals`, asked),
    );
    expect(request.fingerprint).toBeNull();
    const bare = await api(world.owner, 'POST', `${base()}/proposals/${request.id}/decision`, {
      decision: 'approve',
      reason: 'ok',
    });
    expect(codeOf(bare.body)).toBe('VARIABLE_PROPOSAL_SHAPE');
    await ok(
      api(world.owner, 'POST', `${base()}/proposals/${request.id}/decision`, {
        decision: 'approve',
        reason: 'the stg test login',
        type: 'secret',
        value: 'granted-login',
      }),
    );
    const after = await ok<{ variables: { key: string; environment: string; type: string }[] }>(
      api(world.owner, 'GET', base()),
    );
    expect(after.variables.find((v) => v.key === 'TEST_LOGIN')).toMatchObject({
      environment: 'stg',
      type: 'secret',
    });
    const audit = await rows<{ act: string }>(
      sql`SELECT act FROM project_variable_events WHERE key = 'TEST_LOGIN' ORDER BY at, id`,
    );
    expect(audit.map((e) => e.act)).toEqual(['proposed', 'approved']);
    const again = await api(world.agent, 'POST', `${base()}/proposals`, asked);
    expect(codeOf(again.body)).toBe('VARIABLE_EXISTS');
  });
});
