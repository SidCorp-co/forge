/**
 * ISS-735 (FB-327): a judge of a shipped requirement at the requirement could not be declared, since
 * a run took at least one issue, and the only issue near REQ-76 was held by another judge. A run
 * declared with a judging role over a requirement and no issue now opens, taking no lease; a builder
 * over a requirement, a requirement beside issues, and a requirement the project does not hold are
 * refused by name, and a run with neither is refused as before.
 *
 * ISS-2094 criterion 22 (FB-1619): one run over several requirements, under the role that does the
 * work, lists every one on its record; only a judging role records verdicts on them.
 *
 * @direct-test-of packages/core/src/devices/run-requirement.ts
 * @direct-test-of packages/core/src/issues/criteria/recording-session.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestRequirement,
  createTestUser,
  makeAgreeReady,
} from '../helpers/factories.js';
import { projectBuiltFrom } from '../helpers/pattern-world.js';

let projectId = '';
let box = '';
/** A second requirement, agreed, so a verdict on its criterion reaches the run it names. */
let agreed = '';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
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
      name: 'box-req-judge',
      deviceId,
      projectIds: [projectId],
    })
  ).plaintext;
  await createTestRequirement(projectId, 76, 'A shipped capability');
  const person = await userToken(admin.id);
  const on = async (path: string, body: unknown) => {
    const res = await api(person, 'POST', `/api/projects/${projectId}${path}`, body);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    return res.body as Doc;
  };
  agreed = String(
    (
      await on('/requirements', {
        title: 'Sites by name',
        reason: 'planted',
        criteria: [{ body: 'The site list shows each site name' }],
      })
    ).key,
  );
  await makeAgreeReady(projectId, Number(agreed.slice(4)), admin.id);
  await on(`/requirements/${agreed}/revisions/1/propose`, {});
  await on(`/requirements/${agreed}/revisions/1/accept`, { reason: 'Accepted for this test.' });
  await on(`/requirements/${agreed}/agree`, { revision: 1, reason: 'Agreed for this test.' });
  await createTestIssue(projectId, admin.id, 1, { status: 'open', createdAt: new Date() });
  const master = await api(box, 'POST', '/api/devices/me/master-session', {
    projectId,
    name: 'forge-master-req',
    maxJobPanes: 2,
  });
  expect([master.status, JSON.stringify(master.body)]).toEqual([200, expect.any(String)]);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const declare = (body: Record<string, unknown>) =>
  api(box, 'POST', '/api/devices/me/run-sessions', {
    projectId,
    runId: randomUUID(),
    name: 'judge-req',
    ...body,
  });
const preflight = (body: Record<string, unknown>) =>
  api(box, 'POST', '/api/devices/me/run-sessions/preflight', { projectId, ...body });
const codes = (body: unknown): string[] =>
  (((body as Doc).error?.refusals ?? []) as Doc[]).map((r) => String(r.code));

describe('ISS-735 a judge run declared over a requirement', () => {
  it('opens with no issue and no lease, the requirement on its run', async () => {
    const pre = await preflight({ issueKeys: [], requirement: 'REQ-76', role: 'qa' });
    expect([pre.status, codes(pre.body)]).toEqual([200, []]);
    const opened = await declare({ issueKeys: [], requirement: 'req-76', role: 'qa' });
    expect([opened.status, JSON.stringify(opened.body)]).toEqual([200, expect.any(String)]);
    const [run] = (await db.execute(sql`
      SELECT metadata ->> 'runRequirement' AS requirement FROM pipeline_runs
       WHERE id = ${(opened.body as Doc).runId}`)) as unknown as Array<{ requirement: string }>;
    expect(run?.requirement).toBe('["REQ-76"]');
    const [leases] = (await db.execute(sql`
      SELECT count(*)::int AS n FROM issue_leases WHERE project_id = ${projectId}`)) as unknown as Array<{
      n: number;
    }>;
    expect(leases?.n).toBe(0);
  });

  it('refuses a requirement run naming no role, and a requirement beside an issue, by name', async () => {
    for (const body of [
      { issueKeys: [], requirement: 'REQ-76' },
      { issueKeys: ['ISS-1'], requirement: 'REQ-76', role: 'qa' },
      { issueKeys: [], requirement: 'REQ-76', requirements: ['REQ-99'], role: 'qa' },
    ]) {
      const res = await declare(body);
      expect([res.status, codes(res.body)], JSON.stringify(body)).toEqual([
        422,
        ['RUN_REQUIREMENT_MISDECLARED'],
      ]);
    }
  });

  it('opens one general-purpose run over several requirements, every one on its record, moving no issue', async () => {
    const body = {
      issueKeys: [],
      requirements: ['req-76', agreed],
      role: 'general-purpose',
    };
    const pre = await preflight(body);
    expect([pre.status, codes(pre.body)]).toEqual([200, []]);
    const opened = await declare(body);
    expect([opened.status, JSON.stringify(opened.body)]).toEqual([200, expect.any(String)]);
    const [run] = (await db.execute(sql`
      SELECT metadata -> 'runRequirement' AS requirements FROM pipeline_runs
       WHERE id = ${(opened.body as Doc).runId}`)) as unknown as Array<{ requirements: string[] }>;
    expect(run?.requirements).toEqual(['REQ-76', agreed]);

    const verdict = await api(box, 'POST', `/api/projects/${projectId}/requirements/${agreed}/verdicts`, {
      criterion: 'BC-1',
      verdict: 'skipped',
      reason: 'no running build',
      run: (opened.body as Doc).runId,
    });
    expect([codes(verdict.body), JSON.stringify(verdict.body)]).toEqual([
      ['VERDICT_RUN_NOT_JUDGE'],
      expect.stringContaining(`REQ-76, ${agreed} as general-purpose`),
    ]);
  });

  it('refuses a requirement the project does not hold, and a run with neither', async () => {
    const unknown = await preflight({ issueKeys: [], requirement: 'REQ-99', role: 'qa' });
    expect(codes(unknown.body)).toEqual(['RUN_REQUIREMENT_UNKNOWN']);
    const among = await declare({ issueKeys: [], requirements: ['REQ-76', 'REQ-99'], role: 'qa' });
    expect([codes(among.body), JSON.stringify(among.body)]).toEqual([
      ['RUN_REQUIREMENT_UNKNOWN'],
      expect.stringContaining('holds no REQ-99,'),
    ]);
    const neither = await declare({ issueKeys: [], role: 'qa' });
    expect([neither.status, codes(neither.body)]).toEqual([422, ['RUN_SESSION_REFUSED']]);
  });
});
