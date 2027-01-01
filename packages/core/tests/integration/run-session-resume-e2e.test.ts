/**
 * ISS-2396 c24 (FB-1854): a box run whose core session failed while the run stays live on its box is
 * resumed by its master. A builder run's session failed while its master stood at a dialog; core moved
 * the issue back to `open` with no holder, and the master wrote the lease by hand. The resume opens a
 * session for the same box run again, its lease returns to it and the issue to `in_progress`; a session
 * still open, or one the run never had, is refused by name.
 *
 * @direct-test-of packages/core/src/devices/run-session-resume.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { projectBuiltFrom } from '../helpers/pattern-world.js';

const LIFECYCLE = { 'X-Forge-Lifecycle': '10' };

let projectId = '';
let boxPat = '';
let seq = 0;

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
  boxPat = (
    await mintPat({
      permissions: ['*'],
      userId: admin.id,
      name: 'box-resume',
      deviceId,
      projectIds: [projectId],
    })
  ).plaintext;
  const master = await api(boxPat, 'POST', '/api/devices/me/master-session', {
    projectId,
    name: 'forge-master-resume',
    maxJobPanes: 2,
  });
  expect(master.status, JSON.stringify(master.body)).toBe(200);
  for (let n = 1; n <= 3; n += 1)
    await createTestIssue(projectId, admin.id, n, { status: 'open', createdAt: new Date() });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const codes = (body: unknown): string[] =>
  (((body as Doc).error?.refusals ?? []) as Doc[]).map((r) => String(r.code));

const statusOf = async (key: string) =>
  (
    await rows<{ status: string }>(
      sql`SELECT status FROM issues WHERE project_id = ${projectId} AND iss_seq = ${Number(key.slice(4))}`,
    )
  )[0]?.status;

const leaseOf = async (key: string) =>
  (
    await rows<{ session_id: string }>(
      sql`SELECT session_id FROM issue_leases WHERE project_id = ${projectId} AND issue_key = ${key}`,
    )
  )[0]?.session_id ?? null;

/** A run over a fresh issue its builder took to `in_progress`, then its core session failed. */
async function failedUnderLiveRun(): Promise<{ key: string; runId: string; failed: string }> {
  seq += 1;
  const key = `ISS-${seq}`;
  const runId = randomUUID();
  const opened = await api(
    boxPat,
    'POST',
    '/api/devices/me/run-sessions',
    { projectId, runId, issueKeys: [key], name: key },
    LIFECYCLE,
  );
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  const [issue] = await rows<{ id: string }>(
    sql`SELECT id FROM issues WHERE project_id = ${projectId} AND iss_seq = ${seq}`,
  );
  const taken = await api(
    boxPat,
    'POST',
    `/api/issues/${issue?.id}/transition`,
    { toStatus: 'in_progress', reason: 'its builder takes it' },
    LIFECYCLE,
  );
  expect(taken.status, JSON.stringify(taken.body)).toBe(200);
  const failed = String((opened.body as Doc).sessionId);
  // core fails the session and hands the issue back, as when its heartbeat went while the pane stood
  const died = await api(
    boxPat,
    'POST',
    `/api/devices/me/run-sessions/${failed}/close`,
    { outcome: 'died', detail: 'its heartbeat stopped while the master stood at a dialog' },
    LIFECYCLE,
  );
  expect(died.status, JSON.stringify(died.body)).toBe(200);
  return { key, runId, failed };
}

const resume = (runId: string, key: string, failedSessionId: string) =>
  api(
    boxPat,
    'POST',
    '/api/devices/me/run-sessions/resume',
    { projectId, runId, issueKeys: [key], name: key, failedSessionId },
    LIFECYCLE,
  );

describe('a box run whose core session failed is resumed by its master (ISS-2396 c24)', () => {
  it('opens a session for the same run, the lease returns to it and the issue to in_progress', async () => {
    const { key, runId, failed } = await failedUnderLiveRun();
    expect([await statusOf(key), await leaseOf(key)]).toEqual(['open', null]);

    const resumed = await resume(runId, key, failed);

    expect(resumed.status, JSON.stringify(resumed.body)).toBe(200);
    const session = String((resumed.body as Doc).sessionId);
    expect(session).not.toBe(failed);
    expect((resumed.body as Doc).resumed).toEqual([key]);
    expect(await leaseOf(key)).toBe(session);
    expect(await statusOf(key)).toBe('in_progress');

    const again = await resume(runId, key, session);
    expect([again.status, codes(again.body)], 'a live session resumed').toEqual([
      409,
      ['RUN_RESUME_SESSION_LIVE'],
    ]);
  });

  it('refuses a session the run never had, by name, and opens nothing', async () => {
    const { key, runId } = await failedUnderLiveRun();
    const refused = await resume(runId, key, randomUUID());
    expect([refused.status, codes(refused.body)]).toEqual([404, ['RUN_RESUME_SESSION_UNKNOWN']]);
    expect([await statusOf(key), await leaseOf(key)]).toEqual(['open', null]);
  });
});
