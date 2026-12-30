/**
 * ISS-1992 (REQ-137 BC-1): whether a change is user-visible is the lead's or a reviewer's to say,
 * never its builder's. `PUT /api/issues/:id/user-visible` records the mark for a person and for a run
 * declared as a reviewer, and refuses a run declared as the building role by name, writing nothing.
 *
 * @direct-test-of packages/core/src/issues/user-visible-routes.ts
 * @direct-test-of packages/core/src/issues/user-visible-share.ts
 * @direct-test-of packages/core/src/issues/user-visible-master.ts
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
    [204, 'needs_info'],
    [205, 'on_hold'],
    [206, 'in_progress'],
    [207, 'in_progress'],
    [208, 'draft'],
    [209, 'in_progress'],
  ] as const) {
    const issue = await createTestIssue(projectId, admin.id, seq, {
      status: 'in_progress',
      createdAt: new Date(),
      mergedAt: status === 'awaiting_release' ? new Date() : null,
    });
    await replaceCriteria(issue.id, [{ n: 1, statement: 'The site list shows each site name' }]);
    if (status === 'needs_info') {
      const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
      await withKernelMarker(db, (tx) =>
        tx.execute(
          sql`UPDATE issues SET status = 'needs_info', waiting_kind = 'needs_decision' WHERE id = ${issue.id}`,
        ),
      );
    } else await seedIssueStatus(issue.id, status);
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

  it('refuses a box call that names no declared run, so a builder without the lease is not a person', async () => {
    const res = await put(box, 202, { userVisible: false });
    expect(res.status).toBe(422);
    const refusal = ((res.body as Doc).error?.refusals ?? [])[0] as { code: string };
    expect(refusal.code).toBe('USER_VISIBLE_RUN_UNKNOWN');
    expect(await markOf(202)).toBeNull();
  });

  it('records the mark of a run declared as a reviewer', async () => {
    const run = await declare('ISS-202', 'forge:reviewer');
    const res = await put(box, 202, { userVisible: true, run });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await markOf(202)).toBe(true);
  });
});

describe('the master marks a parked issue from its box (ISS-2325 c3)', () => {
  it('planted: run "master" on a parked issue keeps the mark and leaves the park as it is', async () => {
    const res = await put(box, 204, { userVisible: false, run: 'master' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await markOf(204)).toBe(false);
    const [row] = (await db.execute(
      sql`SELECT status FROM issues WHERE id = ${ids.get(204)}`,
    )) as unknown as Array<{ status: string }>;
    expect(row?.status).toBe('needs_info');
  });

  it('an unnamed box call on a parked issue is still refused, writing nothing', async () => {
    const res = await put(box, 205, { userVisible: false });
    const refusal = ((res.body as Doc).error?.refusals ?? [])[0] as {
      code: string;
      detail: string;
    };
    expect(refusal.code).toBe('USER_VISIBLE_RUN_UNKNOWN');
    expect(refusal.detail).toContain('run: "master"');
    expect(await markOf(205)).toBeNull();
  });

  it('run "master" on a working issue is refused: there the master declares a run', async () => {
    const res = await put(box, 206, { userVisible: false, run: 'master' });
    const refusal = ((res.body as Doc).error?.refusals ?? [])[0] as {
      code: string;
      detail: string;
    };
    expect(refusal.code).toBe('USER_VISIBLE_RUN_UNKNOWN');
    expect(refusal.detail).toContain('only a parked issue');
    expect(await markOf(206)).toBeNull();
  });

  it('a building run holding a parked issue on the box is refused by name, whatever run is named', async () => {
    await declare('ISS-207', 'forge:runner');
    await seedIssueStatus(ids.get(207) ?? '', 'on_hold');
    const res = await put(box, 207, { userVisible: false, run: 'master' });
    const refusal = ((res.body as Doc).error?.refusals ?? [])[0] as { code: string };
    expect(refusal.code).toBe('USER_VISIBLE_BY_BUILDER');
    expect(await markOf(207)).toBeNull();
  });
});

describe('the master marks a draft from its box as its own session (ISS-2283 c132, FB-1664)', () => {
  it('an unnamed box call on a draft is refused, naming run "master", and writes nothing', async () => {
    const res = await put(box, 208, { userVisible: false });
    const refusal = ((res.body as Doc).error?.refusals ?? [])[0] as {
      code: string;
      detail: string;
    };
    expect(refusal.code).toBe('USER_VISIBLE_RUN_UNKNOWN');
    expect(refusal.detail).toContain('or a draft, the master sends `run: "master"`');
    expect(await markOf(208)).toBeNull();
  });

  it('planted: run "master" on a draft keeps the mark and leaves it at draft', async () => {
    const res = await put(box, 208, { userVisible: false, run: 'master' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await markOf(208)).toBe(false);
    const [row] = (await db.execute(
      sql`SELECT status FROM issues WHERE id = ${ids.get(208)}`,
    )) as unknown as Array<{ status: string }>;
    expect(row?.status).toBe('draft');
  });

  it('a building run holding a draft on the box is refused by name, whatever run is named', async () => {
    await declare('ISS-209', 'forge:runner');
    await seedIssueStatus(ids.get(209) ?? '', 'draft');
    const res = await put(box, 209, { userVisible: false, run: 'master' });
    const refusal = ((res.body as Doc).error?.refusals ?? [])[0] as { code: string };
    expect(refusal.code).toBe('USER_VISIBLE_BY_BUILDER');
    expect(await markOf(209)).toBeNull();
  });
});

describe('the share of user-visible issues that link a requirement (REQ-137 BC-1)', () => {
  it('reads marked, linked and the issues with no requirement, against the 80% bar', async () => {
    const res = await api(person, 'GET', `/api/projects/${projectId}/user-visible-share`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const share = res.body as {
      marked: number;
      linked: number;
      unlinked: string[];
      share: number | null;
      holds: boolean | null;
    };
    // ISS-202 was marked visible by the reviewer run above and traces no requirement
    expect(share.marked).toBe(1);
    expect(share.linked).toBe(0);
    expect(share.unlinked).toEqual(['ISS-202']);
    expect(share.share).toBe(0);
    expect(share.holds).toBe(false);
  });
});
