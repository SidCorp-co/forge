import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { tellOwnerSummaries } from '../../src/owner-summary-sweep.js';
import { sweepAgentRuns } from '../../src/schedules/agent-runs.js';
import { settleSessionFires } from '../../src/schedules/fires.js';
import { api, userToken } from '../helpers/api.js';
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
 */

// REQ-139 (ISS-2047) end to end on a real database, with core served and a stand-in box: a gated
// prompt schedule starts no session on a read that found nothing, a gate that says neither is a loud
// failure, a woken run posts its four-line record (an action with no evidence is refused), a run that
// ends without one is flagged to the owner, three runs in a row without an action stretch the
// schedule's interval and, at the longest stretch, end it, an action brings it back, and the day's
// share of runs that acted is in the owner's evening message.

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

/** A woken run that ended: its session completed, with or without the record it owes. */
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
});

describe('runs that take no action stretch a schedule and then end it (criterion 3)', () => {
  it('three no-op runs double the interval, an action brings it back, the longest stretch ends it', async () => {
    const id = await create('idle watch', WAKE);
    // enabled so the sweep reads it; its next slot is never claimed here (the tick is not running)
    await api(owner, 'PUT', `/api/schedules/${id}`, { enabled: true });
    expect((await schedule(id)).interval_factor).toBe(1);

    // two no-op runs are not three
    await runAndEnd(id, record(false));
    await runAndEnd(id, record(false));
    await sweepAgentRuns();
    expect((await schedule(id)).interval_factor).toBe(1);

    // the third makes it, whether it left a record or not
    await runAndEnd(id);
    const swept = await sweepAgentRuns();
    expect(swept.stretched).toBe(1);
    const stretched = await schedule(id);
    expect(stretched.interval_factor).toBe(2);
    expect(String(stretched.adjusted_note)).toContain('its last 3 runs took no action');

    // an action returns it to its cron as written
    await runAndEnd(id, record(true));
    expect((await sweepAgentRuns()).restored).toBe(1);
    expect((await schedule(id)).interval_factor).toBe(1);

    // and the stretches go on 2, 4, 8, after which three more end it, naming why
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

    // a person turning it on again starts from the cron as written
    await api(owner, 'PUT', `/api/schedules/${id}`, { enabled: true });
    expect(await schedule(id)).toMatchObject({ enabled: true, interval_factor: 1 });
  }, 120_000);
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
