// A restarted core keeps no owed reading, so the first owed read composed it in the request: about 3.5 s on forge-dev (ISS-2304 r20); the boot composes each resident master's reading behind, and the first read answers from it.
// @direct-test-of packages/core/src/masters/owed-cache.ts
// @direct-test-of packages/core/src/masters/live-master.ts

import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDb, db } from '../../src/db/client.js';
import { composeOwedAtBoot, resetOwedCache } from '../../src/masters/owed-cache.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { bindTestRunner, createTestDevice, createTestUser } from '../helpers/factories.js';
import { seedAtScale } from '../helpers/scale-world.js';

vi.unmock('../../src/masters/owed-cache.js');

let token: string;
let projectId: string;
let deviceId: string;
let app: Awaited<typeof import('../../src/index.js')>['app'];

const KEPT_STATEMENTS = 20;

async function owed() {
  const started = performance.now();
  const res = await app.request(`/api/projects/${projectId}/masters/owed`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = (await res.json()) as { composedAt: string; device: { id: string } };
  const timing = res.headers.get('Server-Timing') ?? '';
  const statements = Number(/desc="(\d+) quer/.exec(timing)?.[1] ?? Number.NaN);
  const ms = Math.round(performance.now() - started);
  if (process.env.OWED_SCALE_OUT)
    appendFileSync(
      process.env.OWED_SCALE_OUT,
      `owed: ${statements} statements, ${ms} ms | ${timing}\n`,
    );
  expect(res.status, JSON.stringify(body).slice(0, 400)).toBe(200);
  return { statements, ms, body };
}

beforeAll(async () => {
  testEnv();
  ({ app } = await import('../../src/index.js'));
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  token = await signUserToken(ownerId);
  projectId = await seedAtScale(ownerId, {
    requirements: 88,
    criteriaPerRequirement: 3,
    issues: 1100,
    criteriaPerIssue: 2,
    verdictsPerCriterion: 1,
    releases: 20,
    feedback: 30,
    activityPerIssue: 2,
    open: 400,
    live: true,
    states: true,
  });
  deviceId = await createTestDevice(ownerId);
  await bindTestRunner(projectId, deviceId);
  const runId = randomUUID();
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status) VALUES (${runId}, ${projectId}, 'interactive', 'running')`);
  await db.execute(sql`
    INSERT INTO agent_sessions (id, project_id, user_id, pipeline_run_id, kind, status, device_id, last_heartbeat_at)
    VALUES (${randomUUID()}, ${projectId}, ${ownerId}, ${runId}, 'master', 'running', ${deviceId}, now())`);
}, 600_000);

afterAll(closeWorld);

describe('the first owed read after a restart', () => {
  it('answers from the reading the boot composed behind for the resident master, sending only the kept read', async () => {
    await closeDb();
    resetOwedCache();
    const resident = await composeOwedAtBoot();
    expect(resident).toBeGreaterThanOrEqual(1);
    const first = await owed();
    expect(first.body.device.id).toBe(deviceId);
    expect(first.statements, 'the first read composed the owed work itself').toBeLessThanOrEqual(
      KEPT_STATEMENTS,
    );
  }, 300_000);
});
