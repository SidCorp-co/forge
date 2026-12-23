/**
 * REQ-130 BC-6: a project master with admissible work and no run in flight for 60 minutes is nudged
 * with the top issue named, and at 2 hours the binding owner is told, once. A master with a run in
 * flight, or idle under the threshold, or beside no admissible work, is left alone.
 *
 * @direct-test-of packages/core/src/idle-master-sweep.ts
 * @direct-test-of packages/core/src/masters/owed-idle.ts
 * @direct-test-of packages/core/src/masters/owed.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';
import { pairTestBox } from '../helpers/paired-box.js';

let projectId = '';
let ownerId = '';
const T0 = Date.now();
const at = (minutes: number) => new Date(T0 + minutes * 60_000);

const bells = async () =>
  (
    (await db.execute(sql`
      SELECT count(*)::int AS n FROM notifications
       WHERE project_id = ${projectId} AND dedupe_key LIKE 'idle-master:%'`)) as unknown as {
      n: number;
    }[]
  )[0]?.n;

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  const run = randomUUID();
  const started = new Date(T0 - 5 * 3_600_000).toISOString();
  await db.execute(sql`INSERT INTO pipeline_runs (id, project_id, kind, status, created_at, started_at, metadata)
    VALUES (${run}, ${projectId}, 'system', 'running', ${started}, ${started}, '{}'::jsonb)`);
  await db.execute(sql`INSERT INTO agent_sessions (project_id, pipeline_run_id, kind, status, started_at, created_at)
    VALUES (${projectId}, ${run}, 'master', 'running', ${started}, ${started})`);
  await createTestIssue(projectId, ownerId, 1, {
    status: 'open',
    createdAt: new Date(T0 - 5 * 3_600_000),
  });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('the idle-master sweep (REQ-130 BC-6)', () => {
  it('is quiet under 60 minutes: a master idle 30 minutes is not nudged', async () => {
    const { sweepIdleMasters, idleMasters } = await import('../../src/idle-master-sweep.js');
    const row = (await idleMasters(at(0))).find((m) => m.projectId === projectId);
    expect(row?.minutes).toBeGreaterThanOrEqual(300);
    // the same project read 30 minutes after its last activity is under the threshold
    const soon = new Date(new Date(row?.idleSince ?? 0).getTime() + 30 * 60_000);
    expect(await sweepIdleMasters(soon)).toEqual({ woken: 0, ownersTold: 0 });
  });

  it('wakes the box of a master idle 61 minutes until one hears it, and tells the owner at 2 hours, once', async () => {
    const { sweepIdleMasters, idleMasters, forgetWokenStretches } = await import(
      '../../src/idle-master-sweep.js'
    );
    forgetWokenStretches();
    const row = (await idleMasters(at(0))).find((m) => m.projectId === projectId);
    const since = new Date(row?.idleSince ?? 0).getTime();
    expect(await sweepIdleMasters(new Date(since + 61 * 60_000))).toEqual({
      woken: 0,
      ownersTold: 0,
    });
    const { deviceId } = await pairTestBox(projectId, { pairedBy: ownerId, actsAs: null });
    const { deviceRoom, roomManager } = await import('../../src/lib/rooms.js');
    const heard: string[] = [];
    const box = { readyState: 1, send: (raw: string) => heard.push(raw) };
    roomManager.subscribe(box as never, deviceRoom(deviceId));
    expect(await sweepIdleMasters(new Date(since + 62 * 60_000))).toEqual({
      woken: 1,
      ownersTold: 0,
    });
    expect(await bells()).toBe(0);
    expect(await sweepIdleMasters(new Date(since + 70 * 60_000))).toEqual({
      woken: 0,
      ownersTold: 0,
    });
    const late = await sweepIdleMasters(new Date(since + 121 * 60_000));
    expect(late.ownersTold).toBe(1);
    await sweepIdleMasters(new Date(since + 130 * 60_000));
    expect(await bells()).toBe(1);
  });

  it("names the top issue in the master's own nudge from the hour, once a stretch, on an unchanged board", async () => {
    const { readMasterWork } = await import('../../src/masters/owed.js');
    const { rememberWorkLines } = await import('../../src/masters/work-lines-seen.js');
    const { deviceId } = await pairTestBox(projectId, { pairedBy: ownerId, actsAs: null });
    const idleFor = (minutes: number) =>
      db.execute(sql`UPDATE agent_sessions
        SET started_at = now() - make_interval(mins => ${minutes}), created_at = now() - make_interval(mins => ${minutes})
        WHERE project_id = ${projectId} AND kind = 'master'`);
    await idleFor(30);
    const before = await readMasterWork(deviceId, projectId);
    expect(before.work.nudge).not.toContain('No run of this project');
    await rememberWorkLines(projectId, before.work.digest, before.lines);

    await idleFor(61);
    const due = await readMasterWork(deviceId, projectId, before.work.digest);
    expect(due.added, 'the idle hour adds no line, so no nudge is typed').toBe(1);
    expect(due.work.nudge).toMatch(/in flight for 61 minutes .* ISS-1 first/);
    await rememberWorkLines(projectId, due.work.digest, due.lines);
    const again = await readMasterWork(deviceId, projectId, due.work.digest);
    expect(again.work.digest).toBe(due.work.digest);
  });

  it("counts no chat as a run: a room bot's open session does not hide the idle hour", async () => {
    const { idleStretchOf } = await import('../../src/idle-master-sweep.js');
    const run = randomUUID();
    await db.execute(sql`INSERT INTO pipeline_runs (id, project_id, kind, status, metadata)
      VALUES (${run}, ${projectId}, 'system', 'running', '{}'::jsonb)`);
    await db.execute(sql`INSERT INTO agent_sessions (project_id, pipeline_run_id, kind, status)
      VALUES (${projectId}, ${run}, 'chat', 'running')`);
    expect((await idleStretchOf(projectId))?.minutes).toBeGreaterThanOrEqual(61);
  });

  it('keeps the idle clock when the master is replaced and a pass dispatched nothing (ISS-2042 live fail)', async () => {
    const { sweepIdleMasters, idleMasters, forgetWokenStretches } = await import(
      '../../src/idle-master-sweep.js'
    );
    forgetWokenStretches();
    const p = (await createTestProject(ownerId)).id;
    await createTestIssue(p, ownerId, 1, {
      status: 'open',
      createdAt: new Date(T0 - 5 * 3_600_000),
    });
    const run = randomUUID();
    await db.execute(sql`INSERT INTO pipeline_runs (id, project_id, kind, status, metadata)
      VALUES (${run}, ${p}, 'system', 'running', '{}'::jsonb)`);
    await db.execute(sql`INSERT INTO agent_sessions (project_id, pipeline_run_id, kind, status, started_at, created_at)
      VALUES (${p}, ${run}, 'master', 'completed', now() - interval '3 hours', now() - interval '3 hours')`);
    const second =
      (await db.execute(sql`INSERT INTO agent_sessions (project_id, pipeline_run_id, kind, status, started_at, created_at)
      VALUES (${p}, ${run}, 'master', 'running', now() - interval '1 minute', now() - interval '1 minute')
      RETURNING id::text AS id`)) as unknown as { id: string }[];
    await db.execute(sql`INSERT INTO master_passes (project_id, master_session_id, verb, started_at, ended_at)
      VALUES (${p}, ${second[0]?.id}, 'triage', now() - interval '30 seconds', now() - interval '10 seconds')`);
    const row = (await idleMasters(new Date())).find((m) => m.projectId === p);
    expect(row?.minutes).toBeGreaterThanOrEqual(179);
    expect((await sweepIdleMasters(new Date())).ownersTold).toBeGreaterThanOrEqual(1);
  });

  it('leaves a master alone while a run is in flight or no work is takeable', async () => {
    const { sweepIdleMasters, idleMasters, forgetWokenStretches } = await import(
      '../../src/idle-master-sweep.js'
    );
    forgetWokenStretches();
    // a project whose master has no takeable work is left alone, however long it idled
    const bare = (await createTestProject(ownerId)).id;
    const run = randomUUID();
    await db.execute(sql`INSERT INTO pipeline_runs (id, project_id, kind, status, metadata)
      VALUES (${run}, ${bare}, 'system', 'running', '{}'::jsonb)`);
    await db.execute(sql`INSERT INTO agent_sessions (project_id, pipeline_run_id, kind, status, started_at)
      VALUES (${bare}, ${run}, 'master', 'running', now() - interval '9 hours')`);
    const { items } = await (await import('../../src/devices/index.js')).readAdmissibleForProjects(
      [bare],
      1,
    );
    expect(items).toEqual([]);
    const idle = (await idleMasters(at(0))).find((m) => m.projectId === bare);
    expect(idle?.minutes).toBeGreaterThanOrEqual(500);
    await sweepIdleMasters(at(0));
    const told = (await db.execute(sql`
      SELECT count(*)::int AS n FROM notifications WHERE project_id = ${bare}`)) as unknown as {
      n: number;
    }[];
    expect(told[0]?.n).toBe(0);
    const deviceRun = randomUUID();
    await db.execute(sql`INSERT INTO pipeline_runs (id, project_id, kind, status, metadata)
      VALUES (${deviceRun}, ${projectId}, 'system', 'running', '{}'::jsonb)`);
    await db.execute(sql`INSERT INTO agent_sessions (project_id, pipeline_run_id, kind, status)
      VALUES (${projectId}, ${deviceRun}, 'run_session', 'running')`);
    expect((await idleMasters(at(0))).some((m) => m.projectId === projectId)).toBe(false);
  });
});
