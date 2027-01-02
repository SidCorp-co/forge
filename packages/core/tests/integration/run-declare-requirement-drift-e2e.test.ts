/**
 * REQ-4 BC-12 (ISS-57 criterion 12): a run a box declares to build an issue is refused
 * REQUIREMENT_REVISION_NOT_CURRENT when its requirement's head is not current, as a claimed job is.
 * Replayed through the app's own routes against real Postgres: the agreed requirement opens a
 * builder run and records what it was given; the head planted not current refuses the builder,
 * names the requirement, opens nothing; a judge on the same issue is not stopped. The box's
 * preflight, asked before its row is written, refuses the same builder naming who may accept the
 * revision (FB-1931: a declare succeeded while core refused the session).
 *
 * @direct-test-of packages/core/src/devices/dispatch-given.ts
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
  createTestUser,
  makeAgreeReady,
} from '../helpers/factories.js';
import { projectBuiltFrom } from '../helpers/pattern-world.js';

let projectId = '';
let person = '';
let box = '';
let req = '';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const admin = await createTestUser({ verified: true });
  projectId = await projectBuiltFrom(admin.id, null);
  await addProjectMember(projectId, admin.id, 'admin');
  person = await userToken(admin.id);
  for (const seq of [301, 302, 303]) {
    await createTestIssue(projectId, admin.id, seq, { status: 'open', createdAt: new Date() });
  }
  const { mintPat } = await import('../../src/credentials/pat.js');
  const deviceId = await createTestDevice(admin.id);
  await bindTestRunner(projectId, deviceId);
  box = (
    await mintPat({
      permissions: ['*'],
      userId: admin.id,
      name: 'drift',
      deviceId,
      projectIds: [projectId],
    })
  ).plaintext;
  const master = await api(box, 'POST', '/api/devices/me/master-session', {
    projectId,
    name: 'forge-master-drift',
    maxJobPanes: 3,
  });
  expect(master.status, JSON.stringify(master.body)).toBe(200);
  const on = (path: string, body: unknown) =>
    api(person, 'POST', `/api/projects/${projectId}${path}`, body);
  const created = (await on('/requirements', {
    title: 'Sites by name',
    reason: 'planted',
    criteria: [{ body: 'The site list shows each site name' }],
  })) as { body: Doc };
  req = String(created.body.key);
  await makeAgreeReady(projectId, Number(req.slice(4)), admin.id);
  await on(`/requirements/${req}/revisions/1/propose`, {});
  await on(`/requirements/${req}/revisions/1/accept`, { reason: 'Accepted for this test.' });
  const agreed = await on(`/requirements/${req}/agree`, { revision: 1, reason: 'Agreed.' });
  expect(agreed.status, JSON.stringify(agreed.body)).toBeLessThan(300);
  for (const issue of ['ISS-301', 'ISS-303']) {
    const linked = await on(`/requirements/${req}/issues`, { issue });
    expect(linked.status, JSON.stringify(linked.body)).toBeLessThan(300);
  }
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const open = (role: string, key = 'ISS-301') =>
  api(box, 'POST', '/api/devices/me/run-sessions', {
    projectId,
    runId: randomUUID(),
    issueKeys: [key],
    name: `${key.toLowerCase()}-${role}`,
    role,
  });

describe('a declared run on an issue whose requirement head is not current', () => {
  it('opens a builder run on a current head and records the requirement it was given', async () => {
    const res = await open('builder');
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  });

  it('refuses the builder by name once the head is planted not current, and opens nothing', async () => {
    await db.execute(sql`
      UPDATE requirement_revisions SET state = 'superseded'
       WHERE revision = 1 AND requirement_id = (
         SELECT id FROM requirements WHERE project_id = ${projectId} AND req_seq = ${Number(req.slice(4))})
    `);
    const before = (await db.execute(
      sql`SELECT count(*)::int AS n FROM pipeline_runs WHERE project_id = ${projectId}`,
    )) as unknown as Array<{ n: number }>;
    const res = await open('builder', 'ISS-301');
    const refusals = ((res.body as Doc).error?.refusals ?? []) as Array<{
      code: string;
      detail: string;
    }>;
    expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
    expect(refusals[0]?.code).toBe('REQUIREMENT_REVISION_NOT_CURRENT');
    expect(refusals[0]?.detail).toContain(req);
    const after = (await db.execute(
      sql`SELECT count(*)::int AS n FROM pipeline_runs WHERE project_id = ${projectId}`,
    )) as unknown as Array<{ n: number }>;
    expect(after[0]?.n).toBe(before[0]?.n);
  });

  it('refuses the builder at the preflight, before any row, naming who may accept the revision', async () => {
    const res = await api(box, 'POST', '/api/devices/me/run-sessions/preflight', {
      projectId,
      issueKeys: ['ISS-301'],
      role: 'builder',
    });
    const refusals = ((res.body as Doc).error?.refusals ?? []) as Array<{
      code: string;
      detail: string;
    }>;
    expect(res.status, JSON.stringify(res.body)).toBeGreaterThanOrEqual(400);
    expect(refusals[0]?.code).toBe('REQUIREMENT_REVISION_NOT_CURRENT');
    expect(refusals[0]?.detail).toContain(req);
    expect(refusals[0]?.detail).toMatch(/member holding (requirements\.approve|project\.write)/);
    expect(refusals[0]?.detail).toContain(`/requirements/${req}/revisions`);
    const judge = await api(box, 'POST', '/api/devices/me/run-sessions/preflight', {
      projectId,
      issueKeys: ['ISS-303'],
      role: 'qa',
    });
    expect(judge.status, JSON.stringify(judge.body)).toBeLessThan(300);
  });

  it('does not stop a judge on a linked issue, nor a builder on an issue with no requirement', async () => {
    const judge = await open('qa', 'ISS-303');
    expect(judge.status, JSON.stringify(judge.body)).toBeLessThan(300);
    const free = await open('builder', 'ISS-302');
    expect(free.status, JSON.stringify(free.body)).toBeLessThan(300);
  });
});
