import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';

/**
 * @direct-test-of packages/core/src/schedules/script-dispatch.ts
 * @direct-test-of packages/core/src/schedules/daily-review-dispatch.ts
 * @direct-test-of packages/core/src/automation/read.ts
 */

type Row = Record<string, unknown>;
const rows = async (q: ReturnType<typeof sql>) => [...(await db.execute(q))] as Row[];

let projectId = '';
let owner = '';

beforeAll(async () => {
  const o = await createTestUser({ verified: true });
  projectId = (await createTestProject(o.id)).id;
  await addProjectMember(projectId, o.id, 'owner');
  owner = await userToken(o.id);
}, 120_000);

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

/** A fire core ran itself that failed: Run now refuses SCHEDULE_RUN_FAILED naming the fire (service.ts runScheduleNow). */
const runFailed = async (scheduleId: string) => {
  const res = await api(owner, 'POST', `/api/schedules/${scheduleId}/run`);
  expect(res.status, JSON.stringify(res.body)).toBe(422);
  expect(JSON.stringify(res.body)).toContain('SCHEDULE_RUN_FAILED');
  const m = JSON.stringify(res.body).match(/\(fire ([0-9a-f-]{36})\)/);
  if (!m?.[1]) throw new Error(`no fire id in ${JSON.stringify(res.body)}`);
  return m[1];
};

const fire = async (fireId: string) => {
  const [f] = await rows(
    sql`SELECT id, status, reason, refusal, error, session_id, run_record, output FROM schedule_runs WHERE id = ${fireId}`,
  );
  if (!f) throw new Error(`no fire ${fireId}`);
  return f;
};

const automation = async (path: string) => {
  const res = await api(owner, 'GET', `/api/projects/${projectId}/automation/${path}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { fire: Row; fires: Row[] };
};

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

  it('a script that returns blind: true ends failed, Run now refuses naming the fire, and the fire reads failed_or_skipped', async () => {
    const id = await scriptSchedule(
      'blind watch',
      "return { blind: true, why: 'ops reads all exit 1' };",
    );
    const fireId = await runFailed(id);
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
