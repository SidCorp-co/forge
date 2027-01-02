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
let owner: (method: string, path: string) => Promise<Reply>;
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
  const { PAT_GRANT_EPOCH } = await import('../../src/credentials/pat-permissions.js');
  const person = (
    await mintPat({
      permissions: ['*'],
      userId: creatorId,
      name: 'owner',
      grantEpoch: PAT_GRANT_EPOCH,
    })
  ).plaintext;
  owner = (method, path) => requester(app, { person })('person', method, path);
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

const liveFacts = (seq: number, over: Record<string, unknown> = {}) => ({
  issueKeys: [`ISS-${seq}`],
  parkedOnHuman: false,
  master: 'alive',
  liveMasterInProject: true,
  thisBoot: true,
  bootEnded: false,
  bound: true,
  process: 'none',
  ledgerDead: false,
  host: 'alive',
  hostEnded: null,
  ended: false,
  declaredAgoMs: 80 * 60_000,
  checkoutGone: null,
  hasSession: true,
  activity: null,
  sessionOverForMs: null,
  subagent: { kind: 'no_turn_end', silentMs: 80 * 60_000 },
  transcript: { kind: 'written', agoMs: 50 * 60_000 },
  releaseDecided: false,
  releaseRefused: false,
  close: null,
  ...over,
});

describe('only work the box reads on its disk keeps a run alive, never its process (ISS-2136 c2, c4)', () => {
  const mark = (runId: string) =>
    db.execute(
      sql`UPDATE pipeline_runs SET metadata = metadata || ${JSON.stringify({
        suspectedZombie: { at: new Date(Date.now() - 31 * 60_000).toISOString() },
      })}::jsonb WHERE id = ${runId}`,
    );
  const state = async (run: { sessionId: string; runId: string }) => {
    const [row] = (await db.execute(sql`
      SELECT s.status, r.metadata -> 'suspectedZombie' AS mark FROM agent_sessions s
        JOIN pipeline_runs r ON r.id = s.pipeline_run_id WHERE s.id = ${run.sessionId}
    `)) as unknown as Array<{ status: string; mark: unknown }>;
    return row;
  };

  it('a suspect that committed or wrote its transcript since its mark is cleared; one only read alive is ended', async () => {
    for (const seq of [5, 6, 7]) await issue(seq);
    const committed = await declare(5);
    const aliveOnly = await declare(6);
    const writing = await declare(7);
    for (const run of [committed, aliveOnly, writing]) {
      await db.execute(sql`UPDATE agent_sessions SET created_at = now() - interval '80 minutes',
        started_at = now() - interval '80 minutes', last_heartbeat_at = now() WHERE id = ${run.sessionId}`);
      await mark(run.runId);
    }
    const asked = [
      liveFacts(5, { worktree: { commitAgoMs: 10 * 60_000, changedAgoMs: null } }),
      liveFacts(6),
      liveFacts(7, { transcript: { kind: 'written', agoMs: 5 * 60_000 } }),
    ];
    for (const facts of asked) {
      const r = await say('POST', '/api/devices/me/run-sessions/verdict', { projectId, facts });
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      expect((r.json as Doc).act).toBe('keep');
    }

    const { reapSilentRuns } = await import('../../src/devices/silent-run-reaper.js');
    await reapSilentRuns(new Date());

    expect(await state(committed), 'a run that only commits ended as a zombie').toEqual({
      status: 'running',
      mark: null,
    });
    expect(await state(writing), 'a run writing its transcript ended').toEqual({
      status: 'running',
      mark: null,
    });
    expect((await state(aliveOnly))?.status, 'a process read alive kept a silent run').toBe(
      'failed',
    );
  }, 120_000);

  it('a fresh commit is recorded with its kind, and a second read inside a minute writes nothing', async () => {
    await issue(8);
    const run = await declare(8);
    const ask = (commitAgoMs: number) =>
      say('POST', '/api/devices/me/run-sessions/verdict', {
        projectId,
        facts: liveFacts(8, { worktree: { commitAgoMs, changedAgoMs: null } }),
      });
    await ask(2 * 60_000);
    const read = async () =>
      (
        (await db.execute(
          sql`SELECT metadata -> 'workSign' AS sign FROM pipeline_runs WHERE id = ${run.runId}`,
        )) as unknown as Array<{ sign: { at: string; kind: string } | null }>
      )[0]?.sign;
    const first = await read();
    expect(first?.kind).toBe('commit');
    await ask(2 * 60_000 - 30_000);
    expect(await read()).toEqual(first);
    const { reapSilentRuns } = await import('../../src/devices/silent-run-reaper.js');
    await reapSilentRuns(new Date());
    expect(await state(run)).toEqual({ status: 'running', mark: null });
  }, 120_000);

  it('the device owner reads each open run with its checkout counts and newest sign of work (ISS-2396 c1)', async () => {
    await issue(9);
    const run = await declare(9);
    const ask = (unpushedCommits: number, changedFiles: number) =>
      say('POST', '/api/devices/me/run-sessions/verdict', {
        projectId,
        facts: liveFacts(9, {
          worktree: { commitAgoMs: 3 * 60_000, changedAgoMs: null, unpushedCommits, changedFiles },
        }),
      });
    expect((await ask(2, 5)).status).toBe(200);
    const read = async () => {
      const r = await owner('GET', `/api/devices/${deviceId}/runs`);
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      return (r.json as unknown as Doc[]).find((x) => x.runId === run.runId);
    };
    const first = await read();
    expect(first?.issueKeys).toEqual(['ISS-9']);
    expect(first?.project?.id).toBe(projectId);
    expect(first?.progress).toMatchObject({ unpushedCommits: 2, changedFiles: 5 });
    expect(first?.lastActivity?.kind).toBe('commit');
    expect(Date.now() - Date.parse(String(first?.lastActivity?.at))).toBeGreaterThanOrEqual(
      3 * 60_000 - 5_000,
    );

    expect((await ask(3, 0)).status).toBe(200);
    expect((await read())?.progress).toMatchObject({ unpushedCommits: 3, changedFiles: 0 });

    const stranger = await createTestUser({ verified: true });
    const { mintPat } = await import('../../src/credentials/pat.js');
    const { PAT_GRANT_EPOCH } = await import('../../src/credentials/pat-permissions.js');
    const other = (
      await mintPat({
        permissions: ['*'],
        userId: stranger.id,
        name: 'x',
        grantEpoch: PAT_GRANT_EPOCH,
      })
    ).plaintext;
    const { app } = await import('../../src/index.js');
    const refused = await requester(app, { other })(
      'other',
      'GET',
      `/api/devices/${deviceId}/runs`,
    );
    expect(refused.status, 'another user read the runs on a device they do not own').toBe(403);
  }, 120_000);
});

describe('one run’s checkout counts stay on that run (ISS-2396 c1)', () => {
  it('two runs reporting different counts each read back their own', async () => {
    for (const seq of [10, 11]) await issue(seq);
    const a = await declare(10);
    const b = await declare(11);
    const report = (seq: number, unpushedCommits: number, changedFiles: number) =>
      say('POST', '/api/devices/me/run-sessions/verdict', {
        projectId,
        facts: liveFacts(seq, {
          worktree: { commitAgoMs: 60_000, changedAgoMs: null, unpushedCommits, changedFiles },
        }),
      });
    expect((await report(10, 1, 4)).status).toBe(200);
    expect((await report(11, 7, 0)).status).toBe(200);
    const r = await owner('GET', `/api/devices/${deviceId}/runs`);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const runs = r.json as unknown as Doc[];
    const progressOf = (runId: string) => runs.find((x) => x.runId === runId)?.progress;
    expect(progressOf(a.runId), 'run B’s counts were written on run A').toMatchObject({
      unpushedCommits: 1,
      changedFiles: 4,
    });
    expect(progressOf(b.runId)).toMatchObject({ unpushedCommits: 7, changedFiles: 0 });
  }, 120_000);
});

describe('a run over a room request (ISS-2396 c6)', () => {
  it('a run over a room request opens with no issue, links to the request, and its progress is found by its box run id (ISS-2396 c6)', async () => {
    const connectionId = crypto.randomUUID();
    const principal = (await createTestUser({ verified: true })).id;
    await db.execute(sql`INSERT INTO integration_connections (id, owner_type, owner_id, provider, config)
      VALUES (${connectionId}, 'user', ${creatorId}, 'rocketchat', '{}'::jsonb)`);
    const [binding] = (await db.execute(sql`
      INSERT INTO integration_bindings (project_id, connection_id, provider, role, config, label)
      VALUES (${projectId}, ${connectionId}, 'rocketchat', 'service', '{"rids":["ROOM-C6"]}'::jsonb, 'support')
      RETURNING id`)) as unknown as Array<{ id: string }>;
    const [room] = (await db.execute(sql`
      INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, principal_user_id)
      VALUES (${projectId}, ${String(binding?.id)}, ${connectionId}, 'ROOM-C6', ${principal})
      RETURNING id`)) as unknown as Array<{ id: string }>;
    const [heard] = (await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, external_id, input)
      VALUES (${String(room?.id)}, ${projectId}, 'T-C6', 'message_in', 'member', 'owner', 'chat-msg-c6',
              '{"text":"catalog shot mockups please"}'::jsonb)
      RETURNING id`)) as unknown as Array<{ id: string }>;
    const requestId = String(heard?.id);
    const body = (over: Record<string, unknown>) => ({
      projectId,
      issueKeys: [],
      role: 'general-purpose',
      runName: 'Catalog shot mockups',
      ...over,
    });

    const unknown = await say(
      'POST',
      '/api/devices/me/run-sessions/preflight',
      body({ request: crypto.randomUUID() }),
    );
    expect(unknown.status, JSON.stringify(unknown.json)).toBe(422);
    expect(JSON.stringify(unknown.json)).toContain('RUN_REQUEST_UNKNOWN');
    const none = await say('POST', '/api/devices/me/run-sessions/preflight', body({}));
    expect(none.status).toBe(422);
    for (const way of ['issueKeys', '`requirements`', '`request`'])
      expect(JSON.stringify(none.json)).toContain(way);
    const beside = await say(
      'POST',
      '/api/devices/me/run-sessions/preflight',
      body({ request: requestId, issueKeys: ['ISS-1'] }),
    );
    expect(JSON.stringify(beside.json)).toContain('RUN_REQUEST_MISDECLARED');

    const byChatId = await say(
      'POST',
      '/api/devices/me/run-sessions/preflight',
      body({ request: 'chat-msg-c6' }),
    );
    expect(byChatId.status, JSON.stringify(byChatId.json)).toBe(200);
    const boxRunId = crypto.randomUUID();
    const opened = await say('POST', '/api/devices/me/run-sessions', {
      ...body({ request: requestId }),
      runId: boxRunId,
      name: 'Catalog shot mockups',
    });
    expect(opened.status, JSON.stringify(opened.json)).toBe(200);
    const sessionId = String((opened.json as Doc).sessionId);
    const [leases] = (await db.execute(
      sql`SELECT count(*)::int AS n FROM issue_leases WHERE session_id = ${sessionId}`,
    )) as unknown as Array<{ n: number }>;
    expect(leases?.n, 'a run over a room request took an issue').toBe(0);

    const verdict = await say('POST', '/api/devices/me/run-sessions/verdict', {
      projectId,
      runId: boxRunId,
      facts: liveFacts(0, {
        issueKeys: [],
        worktree: { commitAgoMs: 60_000, changedAgoMs: null, unpushedCommits: 1, changedFiles: 4 },
      }),
    });
    expect(verdict.status, JSON.stringify(verdict.json)).toBe(200);
    const r = await owner('GET', `/api/devices/${deviceId}/runs`);
    const run = (r.json as unknown as Doc[]).find((x) => x.name === 'Catalog shot mockups');
    expect(run?.issueKeys).toEqual([]);
    expect(run?.request).toEqual({ id: requestId, rid: 'ROOM-C6', thread: 'T-C6' });
    expect(run?.progress, 'a run over no issue reads "Progress unread"').toMatchObject({
      unpushedCommits: 1,
      changedFiles: 4,
    });
  }, 120_000);
});
