/**
 * @direct-test-of packages/core/drizzle/migrations/0771_every_scheduled_run_that_wakes_an_agent_owes_a_record_from_here_on.sql
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  groundBefore,
  type MigrationDb,
  type MigrationGround,
} from '../helpers/migration-ground.js';

let ground: MigrationGround;
let m: MigrationDb;
const projectId = randomUUID();

beforeAll(async () => {
  ground = await groundBefore(
    '0771_every_scheduled_run_that_wakes_an_agent_owes_a_record_from_here_on',
  );
  m = await ground.fresh();
  const userId = randomUUID();
  const orgId = randomUUID();
  await m.sql`INSERT INTO users (id, email, password_hash, kind) VALUES (${userId}, ${`${userId}@forge.test`}, '!x', 'human')`;
  await m.sql`INSERT INTO organizations (id, slug, name, is_personal, created_by) VALUES (${orgId}, 'org-owed', 'Org', false, ${userId})`;
  await m.sql`INSERT INTO projects (id, slug, name, org_id, created_by) VALUES (${projectId}, 'owed', 'P', ${orgId}, ${userId})`;
}, 120_000);

afterAll(async () => {
  await m.drop();
  await ground.drop();
});

const scheduleOf = async (kind: string) => {
  const id = randomUUID();
  await m.sql`INSERT INTO schedules (id, project_id, name, cron, kind, prompt) VALUES (${id}, ${projectId}, ${kind}, '0 1 * * *', ${kind}, ${kind === 'prompt' ? 'go' : null})`;
  return id;
};

const settled = async (scheduleId: string, judged: boolean) => {
  const id = randomUUID();
  await m.sql.begin(async (tx) => {
    await tx`SELECT set_config('forge.kernel_txn', txid_current()::text, true)`;
    await tx`
      INSERT INTO schedule_runs (id, schedule_id, project_id, trigger, status, started_at, finished_at, judged_at, record_flagged_at)
      VALUES (${id}, ${scheduleId}, ${projectId}, 'scheduled', 'success', now(), now(),
              ${judged ? m.sql`now()` : null}, ${judged ? m.sql`now()` : null})`;
  });
  return id;
};

it('keeps the flag of a run whose owner was told, clears the stamp of one that owed none, and judges the untold cleanup run', async () => {
  const prompt = await scheduleOf('prompt');
  const told = await settled(prompt, true);
  await m.sql`INSERT INTO notifications (project_id, type, kind, tier, state, severity, title, schedule_run_id)
    VALUES (${projectId}, 'schedule_report', 'signal', 'ticket', 'emitted', 'warning', 'A scheduled run of "x" ended with no run record', ${told})`;
  const before = await settled(prompt, true);
  const waiting = await settled(prompt, false);
  const cleanup = await settled(await scheduleOf('cleanup'), false);

  await m.migrate();

  const after = await m.sql<{ id: string; flagged: boolean; judged: boolean }[]>`
    SELECT id, record_flagged_at IS NOT NULL AS flagged, judged_at IS NOT NULL AS judged FROM schedule_runs`;
  const read = (id: string) => {
    const r = after.find((x) => x.id === id);
    return { flagged: r?.flagged, judged: r?.judged };
  };
  expect(read(told)).toEqual({ flagged: true, judged: true });
  expect(read(before)).toEqual({ flagged: false, judged: true });
  expect(read(waiting)).toEqual({ flagged: false, judged: false });
  expect(read(cleanup)).toEqual({ flagged: false, judged: true });
});
