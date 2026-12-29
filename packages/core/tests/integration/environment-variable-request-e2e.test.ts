/**
 * An agent that needs a credential it holds no value for (REQ-122 BC-8). ISS-1635 had it request the
 * key by name and the person give the value on approving; ISS-2359 (owner ruling 80312341) retired
 * that step, so the request is refused by name, pointing at the direct write, and the person gives
 * the value with one write, audited as that write.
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

describe('a credential an agent holds no value for is given by a direct write (BC-8, ISS-2359)', () => {
  it('refuses the request by name, holding nothing, and the person’s direct write is the one audited act', async () => {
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
    const request = await api(world.agent, 'POST', `${base()}/proposals`, asked);
    expect(request.status, JSON.stringify(request.body)).toBe(403);
    expect(codeOf(request.body)).toBe('VARIABLE_PROPOSAL_SENSITIVE');
    expect(JSON.stringify(request.body)).toContain('a person gives it through the Secrets page');
    const listed = await ok<{ proposals: unknown[] }>(
      api(world.owner, 'GET', `${base()}/proposals`),
    );
    expect(listed.proposals).toEqual([]);
    await ok(
      api(world.owner, 'POST', base(), {
        key: 'TEST_LOGIN',
        environment: 'stg',
        type: 'secret',
        protected: false,
        value: 'granted-stg-test-login',
      }),
    );
    const after = await ok<{ variables: { key: string; environment: string; type: string }[] }>(
      api(world.owner, 'GET', base()),
    );
    expect(after.variables.find((v) => v.key === 'TEST_LOGIN')).toMatchObject({
      environment: 'stg',
      type: 'secret',
    });
    const audit = await rows<{ act: string; actor_id: string | null }>(
      sql`SELECT act, actor_id FROM project_variable_events WHERE key = 'TEST_LOGIN' ORDER BY at, id`,
    );
    expect(audit).toEqual([{ act: 'created', actor_id: world.ownerId }]);
  });
});
