import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { readScheduleStreaks, streakFails } from '../../src/schedules/streak.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';

/**
 * @direct-test-of packages/core/src/schedules/streak.ts
 */

let projectId = '';
let owner = '';

beforeAll(async () => {
  const o = await createTestUser({ verified: true });
  projectId = (await createTestProject(o.id)).id;
  await addProjectMember(projectId, o.id, 'owner');
  owner = await userToken(o.id);
}, 120_000);

const schedule = async (name: string) => {
  const res = await api(owner, 'POST', '/api/schedules', {
    projectId,
    name,
    cron: '0 * * * *',
    kind: 'prompt',
    prompt: 'Pull the error tracker and file what crossed its threshold.',
    enabled: false,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return String(res.body.id);
};

type Fire = ['success' | 'failed'] | ['skipped', string];

/** Fires planted oldest first, a minute apart, ending a minute ago. */
const plant = async (scheduleId: string, fires: Fire[]) => {
  for (const [i, [status, reason]] of fires.entries()) {
    const at = new Date(Date.now() - (fires.length - i) * 60_000);
    await db.execute(sql`
      INSERT INTO schedule_runs (schedule_id, project_id, trigger, status, reason, started_at, finished_at, created_at)
      VALUES (${scheduleId}, ${projectId}, 'scheduled', ${status}, ${reason ?? null}, ${sqlTimestamp(at)}, ${sqlTimestamp(at)}, ${sqlTimestamp(at)})`);
  }
};

const streakOf = async (scheduleId: string) => {
  const [s] = await readScheduleStreaks({ scheduleId });
  return s ?? null;
};

const fails = (s: Awaited<ReturnType<typeof streakOf>>) =>
  streakFails(s, { enabled: true }, 1, new Date());

describe('a schedule fire that ran its pull to the end with nothing to do (ISS-2094 criterion 10)', () => {
  it('clears the failing streak, so the schedule no longer reads as failing', async () => {
    const id = await schedule('healthy after one failure');
    await plant(id, [['failed'], ['skipped', 'nothing-to-do']]);
    const s = await streakOf(id);
    expect(s?.streak).toBe(0);
    expect(fails(s)).toBe(false);
  });

  it('negative: a failed fire after it still counts toward the streak', async () => {
    const id = await schedule('fails again');
    await plant(id, [['failed'], ['skipped', 'nothing-to-do'], ['failed'], ['failed']]);
    const s = await streakOf(id);
    expect(s?.streak).toBe(2);
    expect(fails(s)).toBe(true);
  });

  it('boundary: a skip that never ran the pull (locked, no change) neither counts nor clears', async () => {
    const id = await schedule('locked after a failure');
    await plant(id, [['failed'], ['skipped', 'gate-refused'], ['skipped', 'no-change']]);
    const s = await streakOf(id);
    expect(s?.streak).toBe(1);
    expect(fails(s)).toBe(true);
  });
});
