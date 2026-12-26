// @direct-test-of packages/core/src/runs/facts-read.ts
// ISS-2304 c4: the run tables every page of runs reads (Needs you's design health, attention, home's
// live runs) sent one statement for each of six small tables a run holds a few rows in.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { newQueryTiming, withQueryTiming } from '../../src/db/query-timing.js';
import { BASE_COLUMNS, type BaseRun, readTables, rowsOf } from '../../src/runs/facts-read.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestDevice,
  createTestProject,
  createTestRunSession,
  createTestUser,
} from '../helpers/factories.js';

let base: BaseRun[];
let runId: string;

beforeAll(async () => {
  testEnv();
  const ownerId = (await createTestUser({ verified: true })).id;
  const projectId = (await createTestProject(ownerId)).id;
  const deviceId = await createTestDevice(ownerId);
  runId = await createTestRunSession(projectId, deviceId, new Date(Date.now() - 60_000), null);
  await db.execute(sql`
    INSERT INTO issue_leases (run_id, issue_key, session_id, device_id, project_id)
    SELECT ${runId}::uuid, 'ISS-1', s.id, ${deviceId}::uuid, ${projectId}::uuid
      FROM agent_sessions s WHERE s.pipeline_run_id = ${runId}::uuid`);
  base = rowsOf<BaseRun>(
    await db.execute(sql`SELECT ${BASE_COLUMNS} FROM pipeline_runs r
      LEFT JOIN issues i ON i.id = r.issue_id WHERE r.id = ${runId}::uuid`),
  );
}, 120_000);

afterAll(closeWorld);

describe("a run's tables", () => {
  it('read its six small tables in one statement, the rows read back as they were', async () => {
    const timing = newQueryTiming();
    const tables = await withQueryTiming(timing, () => readTables(base));
    const t = tables(runId);
    expect(t.leases.map((l) => [l.issue_key, new Date(String(l.acquired_at)).getTime() > 0])).toEqual(
      [['ISS-1', true]],
    );
    expect([t.locks, t.lockRefusals, t.approvals, t.releases, t.phases]).toEqual([[], [], [], [], []]);
    // sessions, jobs, liveness, the six small tables, flips, attempts, and the session's ledger and questions
    expect(timing.queries).toBe(8);
  });
});
