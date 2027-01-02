/**
 * ISS-2284 c134 (FB-1939, flexcore): a judge declared over an issue paused `on_hold` was refused
 * ISSUE_AT_REST, so a parked issue could not be judged without leaving its park. A run in a role that
 * builds nothing (`qa`, `reviewer`) is now declared over it: the preflight admits it, the status and
 * lease stay as they were, and its verdicts are recorded. A builder run over it is still refused.
 *
 * @direct-test-of packages/core/src/devices/run-take.ts
 * @direct-test-of packages/core/src/devices/run-session-preflight.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { replaceCriteria } from '../../src/issues/criteria/service.js';
import { api } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestUser,
} from '../helpers/factories.js';
import { plantLiveBuild } from '../helpers/live-build.js';
import { projectBuiltFrom } from '../helpers/pattern-world.js';

const BUILT = '3333333333333333333333333333333333333333';
let projectId = '';
let box = '';
let issueId = '';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  plantLiveBuild('9999999999999999999999999999999999999999', { [BUILT]: true });
  const { mintPat } = await import('../../src/credentials/pat.js');
  const admin = await createTestUser({ verified: true });
  projectId = await projectBuiltFrom(admin.id, null);
  await addProjectMember(projectId, admin.id, 'admin');
  const deviceId = await createTestDevice(admin.id);
  await bindTestRunner(projectId, deviceId);
  box = (
    await mintPat({
      permissions: ['*'],
      userId: admin.id,
      name: 'box',
      deviceId,
      projectIds: [projectId],
    })
  ).plaintext;
  const issue = await createTestIssue(projectId, admin.id, 7, {
    status: 'on_hold',
    createdAt: new Date(),
    mergedAt: new Date(),
  });
  issueId = issue.id;
  await replaceCriteria(issueId, [{ n: 1, statement: 'The site list shows each site name' }]);
  const master = await api(box, 'POST', '/api/devices/me/master-session', {
    projectId,
    name: 'forge-master-hold',
    maxJobPanes: 2,
  });
  expect(master.status, JSON.stringify(master.body)).toBe(200);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const codes = (body: unknown): string[] =>
  (((body as Doc).error?.refusals ?? []) as Doc[]).map((r) => String(r.code));

async function standing(): Promise<{ status: string; leases: number }> {
  const [row] = (await db.execute(sql`
    SELECT i.status, (SELECT count(*)::int FROM issue_leases l
                       WHERE l.project_id = i.project_id AND l.issue_key = 'ISS-7') AS leases
      FROM issues i WHERE i.id = ${issueId}`)) as unknown as Array<{
    status: string;
    leases: number;
  }>;
  return { status: String(row?.status), leases: Number(row?.leases) };
}

describe('a run declared over an issue on hold (ISS-2284 c134)', () => {
  it('admits a judge, leaves status and lease as they were, and records its verdict', async () => {
    for (const role of ['qa', 'reviewer']) {
      const pre = await api(box, 'POST', '/api/devices/me/run-sessions/preflight', {
        projectId,
        issueKeys: ['ISS-7'],
        role,
      });
      expect([pre.status, codes(pre.body)], role).toEqual([200, []]);
    }
    const runId = randomUUID();
    const opened = await api(box, 'POST', '/api/devices/me/run-sessions', {
      projectId,
      runId,
      issueKeys: ['ISS-7'],
      name: 'iss-7-qa',
      role: 'qa',
    });
    expect([opened.status, codes(opened.body)]).toEqual([200, []]);
    expect(await standing()).toEqual({ status: 'on_hold', leases: 0 });
    const judged = await api(box, 'POST', `/api/issues/${issueId}/verdicts`, {
      criterion: 1,
      verdict: 'pass',
      reason: 'the site list shows each site name on the build',
      identity: { kind: 'commit', sha: BUILT },
      evidence: ['sites.png'],
      judge: 'qa',
      run: runId,
    });
    expect(judged.status, JSON.stringify(judged.body)).toBeLessThan(300);
    expect(await standing()).toEqual({ status: 'on_hold', leases: 0 });
  });

  it('still refuses a builder over it ISSUE_AT_REST, writing nothing', async () => {
    const pre = await api(box, 'POST', '/api/devices/me/run-sessions/preflight', {
      projectId,
      issueKeys: ['ISS-7'],
      role: 'runner',
    });
    expect(codes(pre.body)).toEqual(['ISSUE_AT_REST']);
    expect(await standing()).toEqual({ status: 'on_hold', leases: 0 });
  });
});
