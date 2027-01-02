/**
 * ISS-2284 c48: a dispatched job whose agent session was cancelled is swept through the kill gate
 * and ends cancelled, neither done nor failed, with no retry. Before, the session-lost hop read only
 * failed and cancelled_stale sessions, so the job stood dispatched, holding its slot, for ever.
 *
 * @direct-test-of packages/core/src/jobs/loop-monitor.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestDevice, createTestProject, createTestUser, rows } from '../helpers/factories.js';

let projectId = '';
let ownerId = '';
let deviceId = '';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  deviceId = await createTestDevice(ownerId);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

/** A dispatched job under a session in `status`, its kill asked `killAgoMs` ago and confirmed by the box where given. */
async function plant(
  status: string,
  kill?: { agoMs: number; confirmed: boolean },
): Promise<string> {
  const runId = randomUUID();
  const sessionId = randomUUID();
  const jobId = randomUUID();
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status) VALUES (${runId}, ${projectId}, 'system', 'running')`);
  await db.execute(sql`
    INSERT INTO agent_sessions (id, project_id, user_id, pipeline_run_id, kind, status, device_id)
    VALUES (${sessionId}, ${projectId}, ${ownerId}, ${runId}, 'pipeline', ${status}, ${deviceId})`);
  const asked = kill ? new Date(Date.now() - kill.agoMs).toISOString() : null;
  const confirmed = kill?.confirmed ? new Date().toISOString() : null;
  await db.execute(sql`
    INSERT INTO jobs (id, project_id, pipeline_run_id, created_by, type, status, payload, device_id,
                      agent_session_id, dispatched_at, acked_at, kill_requested_at, kill_confirmed_at, kill_outcome)
    VALUES (${jobId}, ${projectId}, ${runId}, ${ownerId}, 'ad_hoc', 'dispatched', '{}'::jsonb, ${deviceId},
            ${sessionId}, now(), now(), ${asked}::timestamptz, ${confirmed}::timestamptz,
            ${kill?.confirmed ? 'killed' : null})`);
  return jobId;
}

async function jobOf(id: string) {
  const [row] = await rows<{
    status: string;
    failure_kind: string | null;
    kill_requested_at: Date | null;
    retries: number;
  }>(sql`
    SELECT status, failure_kind, kill_requested_at,
           (SELECT count(*)::int FROM jobs r WHERE r.retry_of = j.id) AS retries
      FROM jobs j WHERE id = ${id}`);
  return row;
}

describe('a dispatched job whose session was cancelled', () => {
  it('has its kill asked through the gate, never left dispatched and unasked', async () => {
    const { runLoopMonitor } = await import('../../src/jobs/loop-monitor.js');
    const id = await plant('cancelled');
    await runLoopMonitor(new Date(), { projectId });
    const job = await jobOf(id);
    expect(job?.status).toBe('dispatched');
    expect(job?.kill_requested_at).not.toBeNull();
  });

  it('ends cancelled once the box confirms the kill: no failure kind and no retry', async () => {
    const { runLoopMonitor } = await import('../../src/jobs/loop-monitor.js');
    const id = await plant('cancelled', { agoMs: 120_000, confirmed: true });
    await runLoopMonitor(new Date(), { projectId });
    const job = await jobOf(id);
    expect(job?.status).toBe('cancelled');
    expect(job?.failure_kind).toBeNull();
    expect(job?.retries).toBe(0);
  });

  it('still fails a job whose session failed, as the session-lost hop always has', async () => {
    const { runLoopMonitor } = await import('../../src/jobs/loop-monitor.js');
    const id = await plant('failed', { agoMs: 120_000, confirmed: true });
    await runLoopMonitor(new Date(), { projectId });
    expect((await jobOf(id))?.status).toBe('failed');
  });
});
