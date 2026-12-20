/**
 * ISS-1992 (REQ-137 BC-1): whether a change is user-visible is the lead's or a reviewer's to say,
 * never its builder's. `PUT /api/issues/:id/user-visible` records the mark for a person and for a run
 * declared as a reviewer, and refuses a run declared as the building role by name, writing nothing.
 *
 * @direct-test-of packages/core/src/issues/user-visible-routes.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { replaceCriteria } from '../../src/issues/criteria/service.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestUser,
  seedIssueStatus,
} from '../helpers/factories.js';
import { plantLiveBuild } from '../helpers/live-build.js';
import { projectBuiltFrom } from '../helpers/pattern-world.js';

const BUILT = '2222222222222222222222222222222222222222';

let projectId = '';
let person = '';
let box = '';
const ids = new Map<number, string>();

async function boxCredential(ownerId: string): Promise<string> {
  const { mintPat } = await import('../../src/credentials/pat.js');
  const deviceId = await createTestDevice(ownerId);
  await bindTestRunner(projectId, deviceId);
  const pat = (
    await mintPat({
      permissions: ['*'],
      userId: ownerId,
      name: 'user-visible',
      deviceId,
      projectIds: [projectId],
    })
  ).plaintext;
  const master = await api(pat, 'POST', '/api/devices/me/master-session', {
    projectId,
    name: 'forge-master-user-visible',
    maxJobPanes: 3,
  });
  expect(master.status, JSON.stringify(master.body)).toBe(200);
  return pat;
}

async function ok(r: Promise<{ status: number; body: unknown }>): Promise<Doc> {
  const res = await r;
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body as Doc;
}

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  plantLiveBuild('9999999999999999999999999999999999999999', { [BUILT]: true });
  const admin = await createTestUser({ verified: true });
  projectId = await projectBuiltFrom(admin.id, null);
  await addProjectMember(projectId, admin.id, 'admin');
  person = await userToken(admin.id);
  for (const [seq, status] of [
    [201, 'in_progress'],
    [202, 'awaiting_release'],
    [203, 'in_progress'],
  ] as const) {
    const issue = await createTestIssue(projectId, admin.id, seq, {
      status: 'in_progress',
      createdAt: new Date(),
      mergedAt: status === 'awaiting_release' ? new Date() : null,
    });
    await replaceCriteria(issue.id, [{ n: 1, statement: 'The site list shows each site name' }]);
    await seedIssueStatus(issue.id, status);
    ids.set(seq, issue.id);
  }
  box = await boxCredential(admin.id);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

async function declare(key: string, role: string): Promise<string> {
  const runId = randomUUID();
  await ok(
    api(box, 'POST', '/api/devices/me/run-sessions/preflight', {
      projectId,
      issueKeys: [key],
      role,
    }),
  );
  await ok(
    api(box, 'POST', '/api/devices/me/run-sessions', {
      projectId,
      runId,
      issueKeys: [key],
      name: `${key.toLowerCase()}-${role}`,
      role,
    }),
  );
  return runId;
}

async function markOf(seq: number): Promise<boolean | null> {
  const [r] = (await db.execute(
    sql`SELECT user_visible FROM issues WHERE id = ${ids.get(seq)}`,
  )) as unknown as Array<{ user_visible: boolean | null }>;
  return r?.user_visible ?? null;
}

const put = (credential: string, seq: number, body: Record<string, unknown>) =>
  api(credential, 'PUT', `/api/issues/${ids.get(seq)}/user-visible`, body);

describe('who may say a change is user-visible (REQ-137 BC-1)', () => {
  it('records the mark a person makes, and reads unmarked as null', async () => {
    expect(await markOf(201)).toBeNull();
    const res = await put(person, 201, { userVisible: false });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await markOf(201)).toBe(false);
  });

  it('refuses a run declared as the building role, naming it, and writes nothing', async () => {
    const run = await declare('ISS-203', 'forge:runner');
    const res = await put(box, 203, { userVisible: false, run });
    expect(res.status).toBe(422);
    const refusal = ((res.body as Doc).error?.refusals ?? [])[0] as {
      code: string;
      detail: string;
    };
    expect(refusal.code).toBe('USER_VISIBLE_BY_BUILDER');
    expect(refusal.detail).toContain('never its builder');
    expect(await markOf(203)).toBeNull();
  });

  it('records the mark of a run declared as a reviewer', async () => {
    const run = await declare('ISS-202', 'forge:reviewer');
    const res = await put(box, 202, { userVisible: true, run });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await markOf(202)).toBe(true);
  });
});
