/**
 * REQ-130 BC-6: a project master with admissible work and no run in flight for 60 minutes is nudged
 * with the top issue named, and at 2 hours the binding owner is told, once. A master with a run in
 * flight, or idle under the threshold, or beside no admissible work, is left alone.
 *
 * @direct-test-of packages/core/src/idle-master-sweep.ts
 * @direct-test-of packages/core/src/masters/owed-idle.ts
 * @direct-test-of packages/core/src/masters/owed.ts
 * @direct-test-of packages/core/src/devices/master-outage.ts
 * @direct-test-of packages/core/src/devices/admissible.ts
 * @direct-test-of packages/core/src/issues/reopen-held.ts
 */

import { randomUUID } from 'node:crypto';
import { ISSUE_MACHINE } from '@forge/contracts/issue-machine';
import { AFTER_RELEASE_FIELD, recordAction } from '@forge/contracts/record-events';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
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

const idleProject = async (issues: number) => {
  const p = (await createTestProject(ownerId)).id;
  const ids: string[] = [];
  for (let n = 1; n <= issues; n += 1) {
    const createdAt = new Date(T0 - (10 - n) * 3_600_000);
    ids.push((await createTestIssue(p, ownerId, n, { status: 'open', createdAt })).id);
  }
  const run = randomUUID();
  await db.execute(sql`INSERT INTO pipeline_runs (id, project_id, kind, status, metadata)
    VALUES (${run}, ${p}, 'system', 'running', '{}'::jsonb)`);
  await db.execute(sql`INSERT INTO agent_sessions (project_id, pipeline_run_id, kind, status, started_at, created_at)
    VALUES (${p}, ${run}, 'master', 'running', now() - interval '61 minutes', now() - interval '61 minutes')`);
  const { deviceId } = await pairTestBox(p, { pairedBy: ownerId, actsAs: null });
  const { readMasterWork } = await import('../../src/masters/owed-compose.js');
  const idleSentence = async () =>
    (await readMasterWork(deviceId, p)).work.nudge.match(
      /No run of this project has been in flight.*?At 2 hours the owner is told\./,
    )?.[0] ?? '';
  return { ids, idleSentence, p, deviceId };
};
const passReadsTheBoard = (p: string) =>
  db.execute(sql`INSERT INTO master_passes (project_id, master_session_id, verb, started_at, ended_at)
    SELECT ${p}, s.id, 'triage', now(), now() FROM agent_sessions s
     WHERE s.project_id = ${p} AND s.kind = 'master' LIMIT 1`);
const hold = (issueId: string, until: string) => decide(issueId, [{ key: 'until', value: until }]);
const decide = async (issueId: string, more: { key: string; value: string }[]) => {
  const res = await api(await userToken(ownerId), 'POST', `/api/issues/${issueId}/events`, {
    kind: 'decision',
    contract: 1,
    fields: [
      { key: 'decision', value: 'Keep the hold' },
      { key: 'why', value: 'the one builder slot is held by run f04aa793' },
      ...more,
    ],
  });
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
};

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
    const { readMasterWork } = await import('../../src/masters/owed-compose.js');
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

  it("nudges a master whose every issue its own dated decision holds, naming the first and the hold's words, until a finished pass has read them (REQ-130 BC-6, ePOD 2026-12-23)", async () => {
    const { ids, idleSentence, p, deviceId } = await idleProject(2);
    for (const id of ids) await hold(id, '2099-01-01T02:45Z');
    const said = await idleSentence();
    expect(said, 'BC-6: a board held whole by its master silenced the idle nudge').toContain(
      'ISS-1 first',
    );
    expect(said).toContain('for 61 minutes');
    expect(said).toContain('the one builder slot is held by run f04aa793');
    expect(said, 'FB-1548: the hold prints its time, not only its day').toContain(
      'until 2099-01-01 02:45Z',
    );
    await passReadsTheBoard(p);
    expect(await idleSentence(), 'FB-1548 c1: a finished pass read the holds').toBe('');
    const { readMasterWork, judgedWorkOf } = await import('../../src/masters/owed-compose.js');
    const judged = judgedWorkOf(await readMasterWork(deviceId, p));
    expect(judged.admissible, 'no master is placed for holds a pass has read').toBe(0);
    expect(judged.waiting, 'the held rows stay on the line').toBe(2);
    for (const id of ids) await hold(id, '2099-01-01T02:45Z');
    expect(await idleSentence(), 'the same hold written again wakes nobody').toBe('');
    await hold(String(ids[1]), '2099-02-01T02:45Z');
    expect(await idleSentence(), 'an unread hold nudges').toContain('ISS-2 first');
  });

  it('names the first issue no decision holds, and a held one again from the date its hold ends', async () => {
    const { ids, idleSentence } = await idleProject(2);
    await hold(String(ids[0]), '2099-01-01');
    expect(await idleSentence()).toContain('ISS-2 first');
    await db.execute(sql`UPDATE activity_log
      SET payload = replace(payload::text, '2099-01-01', '2026-01-01')::jsonb
      WHERE issue_id = ${ids[0]}`);
    const lapsed = await idleSentence();
    expect(lapsed).toContain('ISS-1 first');
    expect(lapsed).not.toContain('held by run f04aa793');
  });

  it('wakes no box and tells no owner while every row waits on an event its hold names, and does once it happens (ISS-2283)', async () => {
    const { sweepIdleMasters, idleMasters, forgetWokenStretches } = await import(
      '../../src/idle-master-sweep.js'
    );
    forgetWokenStretches();
    const { ids, idleSentence, p } = await idleProject(1);
    await hold(String(ids[0]), 'variable SID_SSO_CLIENT_ID is set');
    const since = new Date(
      (await idleMasters(new Date())).find((m) => m.projectId === p)?.idleSince ?? 0,
    ).getTime();
    const told = async () =>
      (
        (await db.execute(sql`
          SELECT count(*)::int AS n FROM notifications WHERE project_id = ${p} AND dedupe_key LIKE 'idle-master:%'`)) as unknown as {
          n: number;
        }[]
      )[0]?.n;
    await sweepIdleMasters(new Date(since + 125 * 60_000));
    expect(await told(), 'a board held whole on a variable told the owner').toBe(0);
    expect(await idleSentence()).toBe('');
    await db.execute(sql`
      INSERT INTO project_secrets (project_id, scope, name, value_enc)
      VALUES (${p}, 'var', 'sid-sso-client-id', ${Buffer.from('x')})`);
    await db.execute(sql`
      INSERT INTO project_variables (project_id, key, secret, protected, secret_name, fingerprint)
      VALUES (${p}, 'SID_SSO_CLIENT_ID', true, true, 'sid-sso-client-id', 'f')`);
    await sweepIdleMasters(new Date(since + 126 * 60_000));
    expect(await told()).toBe(1);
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

describe('a board held to a date a finished pass read is quiet (FB-1548 c1)', () => {
  it('wakes no box and tells no owner over a board held to a date a finished pass read, and wakes once the date passes (FB-1548 c1)', async () => {
    const { sweepIdleMasters, idleMasters, forgetWokenStretches } = await import(
      '../../src/idle-master-sweep.js'
    );
    forgetWokenStretches();
    const { ids, idleSentence, p, deviceId } = await idleProject(1);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const { deviceRoom, roomManager } = await import('../../src/lib/rooms.js');
    const heard: string[] = [];
    roomManager.subscribe(
      { readyState: 1, send: (raw: string) => heard.push(raw) } as never,
      deviceRoom(deviceId),
    );
    const since = new Date(
      (await idleMasters(new Date())).find((m) => m.projectId === p)?.idleSince ?? 0,
    ).getTime();
    const told = async () =>
      (
        (await db.execute(sql`
          SELECT count(*)::int AS n FROM notifications WHERE project_id = ${p} AND dedupe_key LIKE 'idle-master:%'`)) as unknown as {
          n: number;
        }[]
      )[0]?.n;
    const mine = async (minutes: number) => {
      const before = heard.length;
      await sweepIdleMasters(new Date(since + minutes * 60_000));
      return heard.length - before;
    };
    expect(await mine(61), 'unheld work raises the 60-minute nudge').toBeGreaterThan(0);
    await hold(String(ids[0]), `${tomorrow}T02:45Z`);
    await passReadsTheBoard(p);
    expect(await mine(62), 'a held board read by a finished pass woke its box').toBe(0);
    expect(await mine(125)).toBe(0);
    expect(await told(), 'the owner was told work waits on an idle master').toBe(0);
    expect(await idleSentence()).toBe('');
    await db.execute(sql`UPDATE activity_log
      SET payload = replace(payload::text, ${tomorrow}, '2026-01-01')::jsonb
      WHERE issue_id = ${ids[0]}`);
    expect(await idleSentence()).toContain('ISS-1 first');
    expect(await mine(126), 'the hold has passed: the master is woken').toBeGreaterThan(0);
    expect(await mine(127), 'once').toBe(0);
    await hold(String(ids[0]), `${tomorrow}T03:00Z`);
    await passReadsTheBoard(p);
    expect(await mine(128)).toBe(0);
    await decide(String(ids[0]), []);
    expect(await idleSentence(), 'a withdrawn hold names its issue again').toContain('ISS-1 first');
    expect(await mine(129), 'the hold is withdrawn: the master is woken').toBeGreaterThan(0);
    expect(await mine(130), 'once').toBe(0);
  });
});

describe('a master that ended over a board its own read holds keep is no outage (ISS-2283, FB-1735)', () => {
  it('raises no outage at 61 or 125 minutes over a hold a finished pass read, and one once the hold lapses', async () => {
    const { sweepMasterOutages } = await import('../../src/devices/index.js');
    const { outageBoardOf } = await import('../../src/masters/index.js');
    const { ids, p } = await idleProject(1);
    expect(await outageBoardOf(p)).toEqual({ waiting: true, quietlyHeld: false });
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    await hold(String(ids[0]), `${tomorrow}T02:45Z`);
    await passReadsTheBoard(p);
    expect(await outageBoardOf(p)).toEqual({ waiting: false, quietlyHeld: true });
    const { transitionSessions } = await import('../../src/agent-sessions/index.js');
    const { agentSessions } = await import('../../src/db/schema.js');
    await transitionSessions(db, {
      to: 'completed',
      set: { failureDetail: 'terminal session vanished', updatedAt: new Date() },
      where: and(eq(agentSessions.projectId, p), eq(agentSessions.kind, 'master')),
      actor: { type: 'system' },
      source: 'idle-master-sweep-e2e',
    });
    const opened = async (minutes: number) => {
      await sweepMasterOutages(new Date(Date.now() + minutes * 60_000));
      return (
        (await db.execute(
          sql`SELECT count(*)::int AS n FROM master_outages WHERE project_id = ${p}`,
        )) as unknown as { n: number }[]
      )[0]?.n;
    };
    expect(await opened(16), 'a held board read as work waiting on an absent master').toBe(0);
    expect(await opened(61)).toBe(0);
    expect(await opened(125)).toBe(0);
    await db.execute(sql`UPDATE activity_log
      SET payload = replace(payload::text, ${tomorrow}, '2026-01-01')::jsonb
      WHERE issue_id = ${ids[0]}`);
    expect(await outageBoardOf(p)).toEqual({ waiting: true, quietlyHeld: false });
    expect(await opened(126), 'the hold has passed and no master serves').toBe(1);
  });
});

describe("a reopen whose remaining work is a person's answer or its release is no work to take (ISS-2093 c13)", () => {
  const REOPENED = new Date(T0 - 60 * 60_000).toISOString();
  const reopened = async (verdict: 'pass' | 'fail', judgedAt?: string) => {
    const { idleSentence, p } = await idleProject(0);
    const { id } = await createTestIssue(p, ownerId, 1, {
      status: 'reopen',
      createdAt: new Date(T0 - 5 * 3_600_000),
    });
    await db.execute(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, machine_version,
                                      actor_type, actor_agency, actor_id, source, created_at)
      VALUES ('issue', ${id}, 'closed', 'reopen', ${ISSUE_MACHINE.shapes.length},
              'user', 'human', ${ownerId}, 'test', ${REOPENED}::timestamptz)`);
    await db.execute(sql`
      INSERT INTO issue_criteria (issue_id, n, statement, position) VALUES (${id}, 1, 'it exports', 0)`);
    await db.execute(sql`
      INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency, identity_kind, commit_sha, created_at)
      SELECT c.id, c.issue_id, ${verdict}, 'judged', 'agent', 'commit', ${'ef56'.repeat(10)},
             coalesce(${judgedAt ?? null}::timestamptz, now())
        FROM issue_criteria c WHERE c.issue_id = ${id}`);
    const { readAdmissibleForProjects } = await import('../../src/devices/index.js');
    const listed = async () =>
      (await readAdmissibleForProjects([p], 20)).items.map((i) => i.issueKey);
    return { id, idleSentence, listed };
  };
  const landedNow = (id: string) =>
    db.execute(sql`UPDATE issues SET merged_at = now() - interval '10 minutes' WHERE id = ${id}`);

  it('lists a reopen with a criterion still to build, and its idle stretch names it', async () => {
    const { idleSentence, listed } = await reopened('fail');
    expect(await listed()).toEqual(['ISS-1']);
    expect(await idleSentence()).toContain('ISS-1 first');
  });

  it('withholds a reopen a person owes an answer, and raises no idle stretch over it', async () => {
    const { id, idleSentence, listed } = await reopened('fail');
    await db.execute(sql`
      INSERT INTO agent_questions (id, project_id, issue_id, status, blocker_kind, steps, created_at)
      SELECT gen_random_uuid(), i.project_id, i.id, 'open', 'human', '[]'::jsonb, now() - interval '30 minutes'
        FROM issues i WHERE i.id = ${id}`);
    expect(await listed(), 'a reopen waiting on a person read as work to take').toEqual([]);
    expect(await idleSentence()).toBe('');
  });

  it('withholds a reopen whose fix round landed and passes, and lists it while a criterion fails', async () => {
    const passing = await reopened('pass');
    await landedNow(passing.id);
    expect(await passing.listed(), 'a reopen waiting on its release read as work to take').toEqual(
      [],
    );
    expect(await passing.idleSentence()).toBe('');

    const failing = await reopened('fail');
    await landedNow(failing.id);
    expect(await failing.listed()).toEqual(['ISS-1']);
  });

  it('withholds a landed reopen whose criterion is recorded judged after the release (ISS-2276 c88)', async () => {
    const held = await reopened('fail');
    await landedNow(held.id);
    const decide = (value: string) =>
      db.execute(sql`
        INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload)
        VALUES (${held.id}, 'user', ${ownerId}, 'human', ${recordAction('decision')},
                ${JSON.stringify({ fields: [{ key: AFTER_RELEASE_FIELD, value }] })}::jsonb)`);
    await decide('2');
    expect(await held.listed(), 'another criterion judged after release frees none').toEqual([
      'ISS-1',
    ]);
    await decide(' 1, 2');
    expect(await held.listed(), 'a reopen waiting on its release read as work to take').toEqual([]);
    expect(await held.idleSentence()).toBe('');
  });

  it('lists a reopen whose round landed over a pass recorded before the reopen, which the close holds (c35)', async () => {
    const before = new Date(T0 - 90 * 60_000).toISOString();
    const stale = await reopened('pass', before);
    await landedNow(stale.id);
    expect(await stale.listed(), 'a pass the landing made stale read as release-only').toEqual([
      'ISS-1',
    ]);

    const atInstant = await reopened('pass', before);
    await db.execute(
      sql`UPDATE issues SET merged_at = ${REOPENED}::timestamptz WHERE id = ${atInstant.id}`,
    );
    expect(
      await atInstant.listed(),
      'a mark at the reopen instant read as a round landed after it',
    ).toEqual(['ISS-1']);
  });
});
