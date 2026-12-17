/**
 * ISS-1888: a project whose open critical issues are all withheld read `admissible=0, owed=0` on
 * `GET masters/owed` with nothing said, so its master was retired idle. Each way the line can leave an
 * open issue out is seeded here on real Postgres, and the owed read must name that issue and its gate;
 * a project that admits nothing on the box names its refusal. Each case first asserts the silent
 * shape (the admissible list is empty) so the plant is proven to reproduce the observation.
 *
 * @direct-test-of packages/core/src/devices/withheld.ts
 * @direct-test-of packages/core/src/masters/owed-read.ts
 * @direct-test-of packages/core/src/masters/owed.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { withKernelMarker } from '../../src/db/kernel-marker.js';
import { readAdmissibleIssues } from '../../src/devices/index.js';
import { readMasterOwedNow } from '../../src/masters/owed-read.js';
import { DEFAULT_POLICY } from '../../src/project-config/default-policy.js';
import {
  closeWorld,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

let ownerId = '';
let say: (method: string, path: string, body?: unknown) => Promise<Reply>;
const hourAgo = () => new Date(Date.now() - 3_600_000);

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  const token = await signUserToken(ownerId);
  const ask = requester(app, { owner: token });
  say = (method, path, body) => ask('owner', method, path, body);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

/** A project bound to its own box with two open critical issues (1 and 2), as sid-growth holds. */
async function world(policy?: Record<string, unknown>) {
  const project = await createTestProject(ownerId, policy ? { policy } : {});
  const deviceId = await createTestDevice(ownerId);
  await bindTestRunner(project.id, deviceId);
  const issues = [];
  for (const seq of [1, 2]) {
    issues.push(
      await createTestIssue(project.id, ownerId, seq, {
        status: 'open',
        createdAt: hourAgo(),
        priority: 'critical',
      }),
    );
  }
  return { projectId: project.id, deviceId, issues: issues as [Issue, Issue] };
}
type Issue = { id: string; key: string };

const listed = (deviceId: string, projectId: string) =>
  readAdmissibleIssues({ deviceId, projectId }).then((r) => r.items.map((i) => i.issueKey));
const reasons = (read: Awaited<ReturnType<typeof readMasterOwedNow>>) =>
  Object.fromEntries(read.withheld.map((w) => [w.issueKey, w.code]));

describe('the owed read names why an open issue is on no line (ISS-1888)', () => {
  it('control: both issues listed, nothing withheld, nothing refused', async () => {
    const w = await world();
    const read = await readMasterOwedNow(w.projectId);
    expect(read.work.admissible).toBe(2);
    expect(read.withheld).toEqual([]);
    expect(read.refused).toEqual([]);
  });

  it('a live blocker holds the dependent: it is named ISSUE_BLOCKED with the blocker', async () => {
    const w = await world();
    await db.execute(sql`
      INSERT INTO issue_dependencies (project_id, from_issue_id, to_issue_id, kind)
      VALUES (${w.projectId}, ${w.issues[0].id}, ${w.issues[1].id}, 'blocks')`);
    const read = await readMasterOwedNow(w.projectId);
    expect(read.work.admissible).toBe(1);
    expect(reasons(read)).toEqual({ 'ISS-2': 'ISSUE_BLOCKED' });
    expect(read.withheld[0]?.detail).toContain('ISS-1');
  });

  it('a live job over each issue withholds both: every one is named ISSUE_WORK_IN_FLIGHT, never an empty list', async () => {
    const w = await world();
    for (const issue of w.issues) {
      const runId = randomUUID();
      await withKernelMarker(db, async (tx) => {
        await tx.execute(sql`
          INSERT INTO pipeline_runs (id, project_id, issue_id, kind, status)
          VALUES (${runId}, ${w.projectId}, ${issue.id}, 'issue', 'running')`);
        await tx.execute(sql`
          INSERT INTO jobs (project_id, issue_id, pipeline_run_id, created_by, type, status, payload, queued_at)
          VALUES (${w.projectId}, ${issue.id}, ${runId}, ${ownerId}, 'code', 'running', '{}'::jsonb, now())`);
      });
    }
    expect(await listed(w.deviceId, w.projectId)).toEqual([]);
    const read = await readMasterOwedNow(w.projectId);
    expect(read.work.admissible).toBe(0);
    expect(reasons(read)).toEqual({
      'ISS-1': 'ISSUE_WORK_IN_FLIGHT',
      'ISS-2': 'ISSUE_WORK_IN_FLIGHT',
    });
  });

  it('manual intake withholds an open issue nobody released: ISSUE_ENTRY_NOT_RELEASED', async () => {
    const w = await world({ ...DEFAULT_POLICY, intake: { mode: 'manual' } });
    expect(await listed(w.deviceId, w.projectId)).toEqual([]);
    const read = await readMasterOwedNow(w.projectId);
    expect(reasons(read)).toEqual({
      'ISS-1': 'ISSUE_ENTRY_NOT_RELEASED',
      'ISS-2': 'ISSUE_ENTRY_NOT_RELEASED',
    });
  });

  it('a policy that declares no `open` state admits nothing: the refusal is in the read and on each issue', async () => {
    const states = { ...((DEFAULT_POLICY as { states?: Record<string, unknown> }).states ?? {}) };
    delete states.open;
    const w = await world({ ...DEFAULT_POLICY, states });
    expect(await listed(w.deviceId, w.projectId)).toEqual([]);
    const read = await readMasterOwedNow(w.projectId);
    expect(read.refused.map((r) => r.code)).toContain('POLICY_STATE_UNDECLARED');
    expect(reasons(read)).toEqual({
      'ISS-1': 'POLICY_STATE_UNDECLARED',
      'ISS-2': 'POLICY_STATE_UNDECLARED',
    });
  });

  it('a decision of the master dated to come holds a critical issue off the line, and the read names it', async () => {
    const w = await world();
    await seedProjectDocument(w.projectId, ownerId, {
      environments: {
        dev: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
      },
    });
    const nextWeek = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    for (const issue of w.issues) {
      ok(
        await say('POST', `/api/issues/${issue.id}/events`, {
          kind: 'decision',
          contract: 1,
          fields: [
            { key: 'decision', value: 'Wait for the window.' },
            { key: 'why', value: 'A deploy freeze runs until then.' },
            { key: 'until', value: nextWeek },
          ],
        }),
        201,
      );
    }
    // every gate passes, the SQL list holds both, and the line is empty: the silence ISS-1888 read
    expect(await listed(w.deviceId, w.projectId)).toHaveLength(2);
    const read = await readMasterOwedNow(w.projectId);
    expect(read.work.admissible).toBe(0);
    expect(read.work.owed).toBe(0);
    expect(reasons(read)).toEqual({
      'ISS-1': 'ISSUE_HELD_BY_DECISION',
      'ISS-2': 'ISSUE_HELD_BY_DECISION',
    });
  });

  it('a project whose runner row is on another box reads no issue there: PROJECT_NOT_BOUND_TO_DEVICE, not silence', async () => {
    const w = await world();
    const other = await createTestDevice(ownerId);
    expect(await listed(other, w.projectId)).toEqual([]);
    const { readWithheldIssues } = await import('../../src/devices/index.js');
    const read = await readWithheldIssues({
      deviceId: other,
      projectId: w.projectId,
      listed: new Set(),
    });
    expect(read.refused.map((r) => r.code)).toEqual(['PROJECT_NOT_BOUND_TO_DEVICE']);
  });
});
