import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  closeWorld,
  type Doc,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

// ISS-2136: the silent-run clock reads a renewed lease as work and tells the master that declared
// the run, not the project's creator. Run against the real SQL of `reapSilentRuns`.

let say: (method: string, path: string, body?: unknown) => Promise<Reply>;
let projectId = '';
let deviceId = '';
let masterUserId = '';
let creatorId = '';
const ids: Record<number, string> = {};

async function issue(seq: number): Promise<void> {
  const [row] = (await db.execute(sql`
    INSERT INTO issues (project_id, iss_seq, title, status, created_by_id)
    VALUES (${projectId}, ${seq}, ${`issue ${seq}`}, 'open', ${creatorId})
    RETURNING id
  `)) as unknown as Array<{ id: string }>;
  ids[seq] = String(row?.id);
}

async function declare(seq: number): Promise<{ sessionId: string; runId: string }> {
  const r = await say('POST', '/api/devices/me/run-sessions', {
    projectId,
    runId: crypto.randomUUID(),
    issueKeys: [`ISS-${seq}`],
    name: `ISS-${seq}`,
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const sessionId = String((r.json as Doc).sessionId ?? (r.json as Doc).id);
  const [row] = (await db.execute(
    sql`SELECT pipeline_run_id FROM agent_sessions WHERE id = ${sessionId}`,
  )) as unknown as Array<{ pipeline_run_id: string }>;
  await db.execute(sql`UPDATE agent_sessions SET created_at = now() - interval '50 minutes',
    started_at = now() - interval '50 minutes' WHERE id = ${sessionId}`);
  await db.execute(sql`UPDATE issue_leases SET acquired_at = now() - interval '50 minutes'
    WHERE session_id = ${sessionId}`);
  return { sessionId, runId: String(row?.pipeline_run_id) };
}

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { mintPat } = await import('../../src/credentials/pat.js');
  creatorId = (await createTestUser({ verified: true })).id;
  masterUserId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(creatorId)).id;
  deviceId = await createTestDevice(creatorId);
  await bindTestRunner(projectId, deviceId);
  for (const seq of [1, 2]) await issue(seq);
  const box = (
    await mintPat({
      permissions: ['*'],
      userId: creatorId,
      name: 'box',
      deviceId,
      projectIds: [projectId],
    })
  ).plaintext;
  const as = requester(app, { box }) as (
    who: 'box',
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<Reply>;
  say = (method, path, body) => as('box', method, path, body);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('silent-run reaper on a real database (ISS-2136)', () => {
  it('a renewed lease keeps a 50-minute-old declaration alive; with none it is a suspect told to its declaring master', async () => {
    const alive = await declare(1);
    const quiet = await declare(2);
    const [master] = (await db.execute(sql`
      INSERT INTO agent_sessions (project_id, user_id, device_id, pipeline_run_id, kind, status)
      VALUES (${projectId}, ${masterUserId}, ${deviceId}, ${alive.runId}, 'master', 'running')
      RETURNING id
    `)) as unknown as Array<{ id: string }>;
    await db.execute(sql`UPDATE agent_sessions SET parent_session_id = ${master?.id}
      WHERE id IN (${alive.sessionId}, ${quiet.sessionId})`);
    const lease = {
      holder: 'iss-1-run',
      renewedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      minutes: 90,
    };
    await db.execute(sql`
      INSERT INTO issue_work_state (issue_id, lease, lease_device_id)
      VALUES (${ids[1]}, ${JSON.stringify(lease)}::jsonb, ${deviceId})
      ON CONFLICT (issue_id) DO UPDATE SET lease = EXCLUDED.lease, lease_device_id = EXCLUDED.lease_device_id
    `);
    await db.execute(sql`DELETE FROM issue_work_state WHERE issue_id = ${ids[2]}`);

    const { reapSilentRuns } = await import('../../src/devices/silent-run-reaper.js');
    const result = await reapSilentRuns(new Date());
    expect(result.suspected).toBe(1);

    const marks = (await db.execute(sql`
      SELECT id, metadata -> 'suspectedZombie' AS mark FROM pipeline_runs
       WHERE id IN (${alive.runId}, ${quiet.runId})
    `)) as unknown as Array<{ id: string; mark: unknown }>;
    expect(marks.find((m) => m.id === alive.runId)?.mark, 'renewed lease read as work').toBeNull();
    expect(marks.find((m) => m.id === quiet.runId)?.mark).not.toBeNull();

    const told = (await db.execute(sql`
      SELECT d.user_id FROM notifications n
        JOIN notification_delivery_members m ON m.notification_id = n.id
        JOIN notification_deliveries d ON d.id = m.delivery_id
       WHERE n.resolution_key = ${`wedge:${quiet.runId}`}
    `)) as unknown as Array<{ user_id: string }>;
    expect(told.map((n) => n.user_id)).toEqual([masterUserId]);
  }, 120_000);
});

describe('only the run’s own holder keeps it alive (ISS-2136)', () => {
  it('a renewal by a holder that also holds an issue outside the run is no sign of work', async () => {
    await issue(3);
    await issue(4);
    const run = await declare(3);
    await db.execute(sql`UPDATE agent_sessions SET created_at = now() - interval '50 minutes',
      started_at = now() - interval '50 minutes' WHERE id = ${run.sessionId}`);
    const renewed = JSON.stringify({
      holder: 'forge-master-box',
      renewedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
      minutes: 90,
    });
    for (const seq of [3, 4])
      await db.execute(sql`
        INSERT INTO issue_work_state (issue_id, lease, lease_device_id)
        VALUES (${ids[seq]}, ${renewed}::jsonb, ${deviceId})
        ON CONFLICT (issue_id) DO UPDATE SET lease = EXCLUDED.lease, lease_device_id = EXCLUDED.lease_device_id`);
    const { reapSilentRuns } = await import('../../src/devices/silent-run-reaper.js');
    await reapSilentRuns(new Date());
    const [mark] = (await db.execute(
      sql`SELECT metadata -> 'suspectedZombie' AS mark FROM pipeline_runs WHERE id = ${run.runId}`,
    )) as unknown as Array<{ mark: unknown }>;
    expect(mark?.mark, 'another holder’s renewal read as this run’s work').not.toBeNull();
  }, 120_000);
});
