import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { firstUserMessageText, readTranscript } from '../../src/agent-sessions/index.js';
import { db } from '../../src/db/client.js';
import { tellOwnerSummaries } from '../../src/owner-summary-sweep.js';
import { sweepAgentRuns } from '../../src/schedules/agent-runs.js';
import { handFireToRetry, settleSessionFires } from '../../src/schedules/fires.js';
import { api, patToken, userToken } from '../helpers/api.js';
import { turnCleanupWindowOn } from '../helpers/cleanup-window.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';
import { boxToken, type Served, serveCore, stopCore } from '../helpers/preview-world.js';
import { SessionBox, SUPPORT_BOX_CAPS } from '../helpers/support-session-box.js';

/**
 * @direct-test-of packages/core/src/schedules/agent-runs.ts
 * @direct-test-of packages/core/src/schedules/run-record.ts
 * @direct-test-of packages/core/src/schedules/dispatch.ts
 * @direct-test-of packages/core/src/schedules/script-dispatch.ts
 * @direct-test-of packages/core/src/schedules/service.ts
 * @direct-test-of packages/core/src/schedules/fires.ts
 * @direct-test-of packages/core/src/schedules/cron.ts
 * @direct-test-of packages/core/src/owner-summary-sweep.ts
 * @direct-test-of packages/core/src/automation/facts.ts
 * @direct-test-of packages/core/src/automation/standing.ts
 */

type Row = Record<string, unknown>;
const rows = async (q: ReturnType<typeof sql>) => [...(await db.execute(q))] as Row[];

let core: Served;
let box: SessionBox;
let projectId = '';
let ownerId = '';
let owner = '';

const WAKE = `return { wake: true, why: 'orders crossed 10 stuck' };`;
const record = (taken: boolean) => ({
  delta: 'Nothing new since the last run.',
  conclusion: 'The queue is where it was.',
  action: taken
    ? { taken: true, said: 'Filed the stuck import once.', evidence: 'ISS-9001' }
    : { taken: false, said: 'Nothing to change; a second breach would make it due.' },
  next: { what: 'Read the queue again', who: 'this schedule', when: 'next run' },
});

beforeAll(async () => {
  const o = await createTestUser({ verified: true });
  ownerId = o.id;
  projectId = (await createTestProject(o.id)).id;
  await addProjectMember(projectId, o.id, 'owner');
  owner = await userToken(o.id);
  core = await serveCore();
  const deviceId = await createTestDevice(o.id);
  await bindTestRunner(projectId, deviceId);
  await db.execute(sql`UPDATE runners SET last_seen_at = now() WHERE device_id = ${deviceId}`);
  await db.execute(
    sql`UPDATE devices SET capabilities = ${SUPPORT_BOX_CAPS}::jsonb WHERE id = ${deviceId}`,
  );
  box = new SessionBox(core.base, await boxToken(o.id, deviceId), deviceId);
  box.finishTurns = false;
  await box.connect();
}, 120_000);

afterAll(async () => {
  box?.control?.close();
  if (core) await stopCore(core);
});

const create = async (name: string, script: string | undefined) => {
  const res = await api(owner, 'POST', '/api/schedules', {
    projectId,
    name,
    cron: '0 * * * *',
    kind: 'prompt',
    prompt: 'Check the stuck-order queue and act on what you find.',
    enabled: false,
    ...(script === undefined ? {} : { script }),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return String(res.body.id);
};

const run = async (scheduleId: string) => {
  const res = await api(owner, 'POST', `/api/schedules/${scheduleId}/run`);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return String(res.body.fireId);
};

const fire = async (fireId: string) => {
  const [f] = await rows(
    sql`SELECT id, status, reason, refusal, error, session_id, run_record, output FROM schedule_runs WHERE id = ${fireId}`,
  );
  if (!f) throw new Error(`no fire ${fireId}`);
  return f;
};

const fail = async (fireId: string, reason: string, detail: string | null = null) => {
  const sessionId = String((await fire(fireId)).session_id);
  await db.execute(
    sql`UPDATE agent_sessions SET failure_reason = ${reason}, failure_detail = ${detail} WHERE id = ${sessionId}`,
  );
  await settleSessionFires(db, {
    sessionIds: [sessionId],
    sessionStatus: 'failed',
    actor: { type: 'system' },
    source: 'test',
  });
};

/** A running session no box holds, so nothing but the test ends it. */
const liveSession = async (on: string): Promise<Row> => {
  const [session] = await rows(sql`
    WITH r AS (INSERT INTO pipeline_runs (project_id, kind, status, started_at, metadata)
               VALUES (${on}, 'system', 'running', now(), '{}'::jsonb) RETURNING id)
    INSERT INTO agent_sessions (project_id, pipeline_run_id, kind, status)
    SELECT ${on}::uuid, r.id, 'chat', 'running' FROM r RETURNING id, pipeline_run_id`);
  if (!session) throw new Error('no session was planted');
  return session;
};

const liveFire = async (scheduleId: string, sessionId: unknown) => {
  const [planted] = await rows(sql`
    INSERT INTO schedule_runs (schedule_id, project_id, trigger, status, session_id, started_at)
    VALUES (${scheduleId}, ${projectId}, 'manual', 'running', ${sessionId}, now()) RETURNING id`);
  return String(planted?.id);
};

const minutesOn = (n: number) => new Date(Date.now() + n * 60_000);

const noticesOf = (fireId: string) =>
  rows(sql`SELECT title, body FROM notifications WHERE schedule_run_id = ${fireId}`);

const automation = async (path: string) => {
  const res = await api(owner, 'GET', `/api/projects/${projectId}/automation/${path}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { fire: Row; fires: Row[] };
};

const runAndEnd = async (scheduleId: string, record_?: ReturnType<typeof record>) => {
  const fireId = await run(scheduleId);
  const f = await fire(fireId);
  expect(f.session_id, `fire ${fireId} woke no session: ${JSON.stringify(f)}`).not.toBeNull();
  if (record_) {
    const posted = await api(owner, 'POST', `/api/schedules/runs/${fireId}/record`, record_);
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
  }
  await settleSessionFires(db, {
    sessionIds: [String(f.session_id)],
    sessionStatus: 'completed',
    actor: { type: 'system' },
    source: 'test',
  });
  return fireId;
};

const schedule = async (id: string) => {
  const [s] = await rows(
    sql`SELECT enabled, interval_factor, adjusted_note, next_run_at FROM schedules WHERE id = ${id}`,
  );
  if (!s) throw new Error(`no schedule ${id}`);
  return s;
};

describe('a gated prompt schedule starts a session only on a wake (criterion 1)', () => {
  it('a read that found no change starts no session and the fire says so', async () => {
    const id = await create('quiet read', 'return { wake: false };');
    const fireId = await run(id);
    const f = await fire(fireId);
    expect(f).toMatchObject({ status: 'skipped', reason: 'no-change', session_id: null });
    const sessions = await rows(
      sql`SELECT id FROM agent_sessions WHERE metadata ->> 'scheduleId' = ${id}`,
    );
    expect(sessions).toHaveLength(0);
  });

  it('a read that crossed a threshold starts the session, and the brief carries its fire id', async () => {
    const id = await create('crossed read', WAKE);
    const fireId = await run(id);
    const f = await fire(fireId);
    expect(f).toMatchObject({ status: 'running' });
    expect(f.session_id).not.toBeNull();
    expect(String(f.output ?? '')).toBe('');
  });

  it.each([
    ['a script that returns nothing', 'ctx.log("looked");'],
    ['a script that returns a string', "return 'wake';"],
    ['a verdict that is no boolean', 'return { wake: 1 };'],
  ])('%s fails the fire by name and starts nothing', async (_, script) => {
    const id = await create(`no verdict ${script.length}`, script);
    const res = await api(owner, 'POST', `/api/schedules/${id}/run`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    const [f] = await rows(
      sql`SELECT status, refusal, error, session_id FROM schedule_runs WHERE schedule_id = ${id}`,
    );
    expect(f).toMatchObject({
      status: 'failed',
      refusal: 'SCHEDULE_GATE_NO_VERDICT',
      session_id: null,
    });
    expect(String(f?.error)).toContain('return { wake: false }');
  });

  it('a prompt schedule with no script is woken by its cron as it always was', async () => {
    const id = await create('ungated', undefined);
    const f = await fire(await run(id));
    expect(f.session_id).not.toBeNull();
  });
});

describe('a scheduled run ends in a four-line record (criterion 2)', () => {
  it('refuses an action with no evidence by name, keeps a whole record, refuses one after the run ended', async () => {
    const id = await create('records', WAKE);
    const fireId = await run(id);
    const bare = { ...record(true), action: { taken: true, said: 'Filed it.' } };
    const refused = await api(owner, 'POST', `/api/schedules/runs/${fireId}/record`, bare);
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.body)).toContain('SCHEDULE_RECORD_NO_EVIDENCE');
    expect((await fire(fireId)).run_record).toBeNull();

    const cut = await api(owner, 'POST', `/api/schedules/runs/${fireId}/record`, {
      delta: 'x',
      conclusion: 'y',
    });
    expect(cut.status).toBeGreaterThanOrEqual(400);

    const kept = await api(owner, 'POST', `/api/schedules/runs/${fireId}/record`, record(true));
    expect(kept.status, JSON.stringify(kept.body)).toBe(201);
    expect((await fire(fireId)).run_record).toMatchObject({ action: { taken: true } });

    await settleSessionFires(db, {
      sessionIds: [String((await fire(fireId)).session_id)],
      sessionStatus: 'completed',
      actor: { type: 'system' },
      source: 'test',
    });
    const late = await api(owner, 'POST', `/api/schedules/runs/${fireId}/record`, record(false));
    expect(late.status).toBe(422);
    expect(JSON.stringify(late.body)).toContain('SCHEDULE_RECORD_RUN_ENDED');
  });

  it('refuses a record for a fire that started no agent session', async () => {
    const id = await create('quiet for record', 'return { wake: false };');
    const fireId = await run(id);
    const res = await api(owner, 'POST', `/api/schedules/runs/${fireId}/record`, record(false));
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain('SCHEDULE_RECORD_NOT_AN_AGENT_RUN');
  });

  it('flags to the owner a run that ended with none, once', async () => {
    const id = await create('forgetful', WAKE);
    const fireId = await runAndEnd(id);
    expect((await sweepAgentRuns()).flagged).toBeGreaterThanOrEqual(1);
    const told = await rows(sql`
      SELECT d.user_id, n.title FROM notifications n
        JOIN notification_delivery_members m ON m.notification_id = n.id
        JOIN notification_deliveries d ON d.id = m.delivery_id
       WHERE n.schedule_run_id = ${fireId}`);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ user_id: ownerId });
    expect(String(told[0]?.title)).toContain('forgetful');
    await sweepAgentRuns();
    expect(
      await rows(sql`SELECT id FROM notifications WHERE schedule_run_id = ${fireId}`),
    ).toHaveLength(1);
  });

  it('flags a failed run that left none, once its failover is settled, naming how it failed', async () => {
    const fireId = await run(await create('blind', WAKE));
    await fail(fireId, 'audit_ran_blind');
    expect((await fire(fireId)).status).toBe('failed');
    await sweepAgentRuns();
    expect(await noticesOf(fireId), 'flagged while it may still fail over').toHaveLength(0);
    await sweepAgentRuns(minutesOn(2));
    await sweepAgentRuns(minutesOn(3));
    const told = await noticesOf(fireId);
    expect(told).toHaveLength(1);
    expect(String(told[0]?.title)).toContain('"blind" failed with no run record');
    expect(String(told[0]?.body)).toContain('audit_ran_blind');
  });

  it('flags no failed run that left its record, and none core refused to start', async () => {
    const id = await create('kept', WAKE);
    const kept = await run(id);
    await api(owner, 'POST', `/api/schedules/runs/${kept}/record`, record(false));
    await fail(kept, 'audit_ran_blind');
    const refused = await run(id);
    await fail(refused, 'session_authority_refused', 'SCHEDULE_OWNER_GONE: no owner');
    expect((await fire(refused)).refusal).toBe('SCHEDULE_OWNER_GONE');
    await sweepAgentRuns(minutesOn(2));
    expect(await noticesOf(kept)).toHaveLength(0);
    expect(await noticesOf(refused)).toHaveLength(0);
  });

  it('judges a run another box took over by its own end, whatever was said of the first try', async () => {
    const fireId = await run(await create('retried', WAKE));
    const failedSessionId = String((await fire(fireId)).session_id);
    await fail(fireId, 'audit_ran_blind');
    await sweepAgentRuns(minutesOn(2));
    const again = await liveSession(projectId);
    expect(
      await handFireToRetry({
        failedSessionId,
        retry: { id: String(again.id), pipelineRunId: String(again.pipeline_run_id) },
        disposition: 'another box took it',
      }),
    ).toBe(true);
    expect((await automation(`fires/${fireId}`)).fire.recordMissing).toBe(false);
    await settleSessionFires(db, {
      sessionIds: [String(again.id)],
      sessionStatus: 'completed',
      actor: { type: 'system' },
      source: 'test',
    });
    await sweepAgentRuns();
    expect((await automation(`fires/${fireId}`)).fire.recordMissing).toBe(true);
  });

  it("owes one from the cleanup window's run too: its brief names the call, and its silence is flagged", async () => {
    const window = await turnCleanupWindowOn(projectId, ownerId, { enabled: false });
    const debt = await api(owner, 'POST', `/api/projects/${projectId}/debts`, {
      items: [
        {
          kind: 'red',
          check: 'verify',
          where: 'scripts/check-copy-budget.mjs',
          detail: 'copy budget over by 12 lines',
          impact: { type: 'config', rating: 'low', reason: 'a budget gate' },
        },
      ],
    });
    expect(debt.status, JSON.stringify(debt.body)).toBeLessThan(300);
    const silent = await run(window);
    const said = firstUserMessageText(
      await readTranscript(String((await fire(silent)).session_id)),
    );
    expect(said).toContain('/cleanup-reports');
    expect(said).toContain(`schedules/runs/${silent}/record`);
    expect(said).toContain(`automation/schedules/${window}?firesLimit=2`);
    await fail(silent, 'audit_ran_blind');
    await sweepAgentRuns(minutesOn(2));
    expect(await noticesOf(silent)).toHaveLength(1);

    const kept = await run(window);
    const posted = await api(owner, 'POST', `/api/schedules/runs/${kept}/record`, record(true));
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    await fail(kept, 'audit_ran_blind');
    await sweepAgentRuns(minutesOn(2));
    expect(await noticesOf(kept)).toHaveLength(0);
  });

  it('takes the record of a run on another project from the token fenced to that project', async () => {
    const other = (await createTestProject(ownerId)).id;
    await addProjectMember(other, ownerId, 'owner');
    const id = await create('across', WAKE);
    const here = await liveFire(id, (await liveSession(projectId)).id);
    const there = await liveFire(id, (await liveSession(other)).id);
    const fenced = await patToken(ownerId, [other]);
    const post = (fireId: string) =>
      api(fenced, 'POST', `/api/schedules/runs/${fireId}/record`, record(false));
    expect((await post(here)).status).toBe(404);
    const res = await post(there);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it('answers the record on its fire and its schedule, and says which run owed one and left none', async () => {
    const id = await create('read back', WAKE);
    const kept = await runAndEnd(id, record(true));
    const silent = await runAndEnd(id);
    await sweepAgentRuns();
    expect((await automation(`fires/${kept}`)).fire).toMatchObject({
      record: record(true),
      recordMissing: false,
      attentionGroup: 'produced',
    });
    const { fires } = await automation(`schedules/${id}?firesLimit=2`);
    expect(fires.map((f) => [f.id, f.record, f.recordMissing])).toEqual([
      [silent, null, true],
      [kept, record(true), false],
    ]);
    const { fires: standing } = await automation('standing');
    expect(standing.find((f) => f.id === kept)?.record).toEqual(record(true));
  });
});

describe('runs that take no action stretch a schedule and then end it (criterion 3)', () => {
  it('three no-op runs double the interval, an action brings it back, the longest stretch ends it', async () => {
    const id = await create('idle watch', WAKE);
    await api(owner, 'PUT', `/api/schedules/${id}`, { enabled: true });
    expect((await schedule(id)).interval_factor).toBe(1);

    await runAndEnd(id, record(false));
    await runAndEnd(id, record(false));
    await sweepAgentRuns();
    expect((await schedule(id)).interval_factor).toBe(1);

    await runAndEnd(id);
    const swept = await sweepAgentRuns();
    expect(swept.stretched).toBe(1);
    const stretched = await schedule(id);
    expect(stretched.interval_factor).toBe(2);
    expect(String(stretched.adjusted_note)).toContain('its last 3 runs took no action');

    await runAndEnd(id, record(true));
    expect((await sweepAgentRuns()).restored).toBe(1);
    expect((await schedule(id)).interval_factor).toBe(1);

    for (const expected of [2, 4, 8]) {
      for (let i = 0; i < 3; i++) await runAndEnd(id, record(false));
      await sweepAgentRuns();
      expect((await schedule(id)).interval_factor).toBe(expected);
    }
    for (let i = 0; i < 3; i++) await runAndEnd(id, record(false));
    expect((await sweepAgentRuns()).ended).toBe(1);
    const ended = await schedule(id);
    expect(ended).toMatchObject({ enabled: false, next_run_at: null });
    expect(String(ended.adjusted_note)).toContain('ended');

    await api(owner, 'PUT', `/api/schedules/${id}`, { enabled: true });
    expect(await schedule(id)).toMatchObject({ enabled: true, interval_factor: 1 });
  }, 120_000);

  it('counts no run that owed no record: two from before the rule and one idle run stretch nothing', async () => {
    const id = await create('older than the rule', WAKE);
    await api(owner, 'PUT', `/api/schedules/${id}`, { enabled: true });
    const old = [await runAndEnd(id), await runAndEnd(id)];
    for (const o of old) {
      await db.execute(sql`UPDATE schedule_runs SET judged_at = now() WHERE id = ${o}`);
    }
    await runAndEnd(id, record(false));
    await sweepAgentRuns();
    expect((await schedule(id)).interval_factor).toBe(1);
    for (const o of old) {
      expect((await automation(`fires/${o}`)).fire.recordMissing).toBe(false);
    }
  });
});

describe('a run whose own record says it could not act is a failure, not a no-op (ISS-2047)', () => {
  const stuck = { ...record(false), couldNotAct: true };

  it('ends failed naming its own record, stretches nothing, and is no success on the schedule', async () => {
    const id = await create('cannot read', WAKE);
    await api(owner, 'PUT', `/api/schedules/${id}`, { enabled: true });
    await runAndEnd(id, record(false));
    await runAndEnd(id, record(false));
    const blind = await runAndEnd(id, stuck);
    expect(await fire(blind)).toMatchObject({ status: 'failed' });
    expect(String((await fire(blind)).error)).toContain('its own run record says it could not act');
    await sweepAgentRuns();
    expect((await schedule(id)).interval_factor, 'a could-not-act run counted as a no-op').toBe(1);
    const { fires } = await automation(`schedules/${id}?firesLimit=1`);
    expect(fires[0]).toMatchObject({ id: blind, status: 'failed' });
  });

  it('puts a schedule stretched on a miscounted run back to its cron, with no reset', async () => {
    const id = await create('stuck at 2', WAKE);
    await api(owner, 'PUT', `/api/schedules/${id}`, { enabled: true });
    await runAndEnd(id, record(false));
    await runAndEnd(id, record(false));
    const miscounted = await runAndEnd(id, record(false));
    await db.execute(
      sql`UPDATE schedule_runs SET run_record = ${JSON.stringify(stuck)}::jsonb WHERE id = ${miscounted}`,
    );
    await db.execute(
      sql`UPDATE schedules SET interval_factor = 2, adjusted_at = now() + interval '1 second', adjusted_note = 'stretched: planted' WHERE id = ${id}`,
    );
    await new Promise((r) => setTimeout(r, 1100));
    expect((await schedule(id)).interval_factor).toBe(2);
    await sweepAgentRuns();
    const back = await schedule(id);
    expect(back.interval_factor).toBe(1);
    expect(String(back.adjusted_note)).toContain('could not act');
  });
});

describe("the day's share of runs that acted is in the owner's evening message (criterion 4)", () => {
  it('says how many scheduled agent runs acted, and how many reads woke none', async () => {
    const now = new Date();
    await tellOwnerSummaries(now);
    const told = await rows(sql`
      SELECT body FROM notifications
       WHERE project_id = ${projectId} AND dedupe_key = ${`owner-asks-summary:${projectId}:${now.toISOString().slice(0, 10)}`}`);
    expect(told).toHaveLength(1);
    expect(String(told[0]?.body)).toMatch(
      /Scheduled agent runs, last 24h: \d+ of \d+ took an action \(\d+%\)/,
    );
    expect(String(told[0]?.body)).toMatch(/\d+ scheduled reads found no change and woke no agent/);
  });
});

describe('a script fire that read nothing is failed, never success (ISS-2047 criterion 6)', () => {
  const scriptSchedule = async (name: string, script: string) => {
    const res = await api(owner, 'POST', '/api/schedules', {
      projectId,
      name,
      cron: '0 * * * *',
      kind: 'script',
      script,
      enabled: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return String(res.body.id);
  };

  it('a script that returns blind: true ends failed, reads failed_or_skipped and counts in the streak', async () => {
    const id = await scriptSchedule('blind watch', "return { blind: true, why: 'ops reads all exit 1' };");
    const fireId = await run(id);
    const f = await fire(fireId);
    expect(f).toMatchObject({ status: 'failed', refusal: 'SCRIPT_FIRE_BLIND' });
    expect(String(f.error)).toContain('ops reads all exit 1');
    const { fire: standing } = await automation(`fires/${fireId}`);
    expect(standing).toMatchObject({ status: 'failed', attentionGroup: 'failed_or_skipped' });
  });

  it('a script that sees something stays success', async () => {
    const id = await scriptSchedule('seeing watch', 'return { blind: false };');
    expect(await fire(await run(id))).toMatchObject({ status: 'success' });
  });
});

describe("a schedule's last fires are one read (ISS-2047 criterion 7)", () => {
  it('lists the fires of one schedule newest first with status and record, and no other schedule’s', async () => {
    const id = await create('listed fires', 'return { wake: false };');
    const other = await create('other fires', 'return { wake: false };');
    const first = await run(id);
    const second = await run(id);
    await run(other);
    const res = await api(
      owner,
      'GET',
      `/api/projects/${projectId}/automation/fires?scheduleId=${id}&firesLimit=2`,
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const list = res.body as { fires: Row[]; firesTotal: number };
    expect(list.fires.map((f) => f.id)).toEqual([second, first]);
    expect(list.fires[0]).toMatchObject({ status: 'skipped', scheduleId: id });
    expect(list.firesTotal).toBe(2);
  });

  it('refuses a request naming no schedule', async () => {
    const res = await api(owner, 'GET', `/api/projects/${projectId}/automation/fires`);
    expect(res.status).toBe(400);
  });
});

describe('a daily_review or cleanup schedule carries a gate script (ISS-2047 criterion 5)', () => {
  it('a daily_review whose gate returns wake: false ends skipped no-change and hands no master a brief', async () => {
    const res = await api(owner, 'POST', '/api/schedules', {
      projectId,
      name: 'gated review',
      cron: '0 3 * * *',
      kind: 'daily_review',
      script: "ctx.log('nothing moved'); return { wake: false };",
      enabled: false,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const f = await fire(await run(String(res.body.id)));
    expect(f).toMatchObject({ status: 'skipped', reason: 'no-change', session_id: null });
    expect(String(f.output)).toContain('nothing moved');
    const handed = await rows(
      sql`SELECT 1 FROM session_inbox WHERE intent_id LIKE ${`daily-review:${projectId}:%`}`,
    );
    expect(handed).toHaveLength(0);
  });
});
