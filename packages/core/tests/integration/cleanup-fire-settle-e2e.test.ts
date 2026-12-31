/**
 * ISS-814 (REQ-79 BC-9): a cleanup fire ends with its report posted or failed, naming the gap. The
 * session a fire starts is completed through the session machine, as a box ending its turn does,
 * and the fire's settlement is read back.
 *
 * ISS-1058: the ledger's window carries its newest fire, so Activity's cleanup row says a run going now,
 * and a run that ended with no report, from the fire's own record.
 *
 * ISS-2396 c5 (FB-1506): a run failed for silence gives its id, names its box going down, and a report
 * filed later for it shows when and at which commit, while the run still reads failed.
 *
 * @direct-test-of packages/core/src/schedules/fires.ts
 * @direct-test-of packages/core/src/schedules/cleanup-window.ts
 */

import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { transitionSessions } from '../../src/agent-sessions/index.js';
import { cleanupFirePlan } from '../../src/cleanup/fire.js';
import { db } from '../../src/db/client.js';
import { agentSessions } from '../../src/db/schema.js';
import { api, userToken } from '../helpers/api.js';
import { plantSource } from '../helpers/cleanup-source.js';
import { turnCleanupWindowOn } from '../helpers/cleanup-window.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestDevice,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';

// a cleanup report's base is read on the project's source host (ISS-912): planted, never a real one
vi.mock('../../src/integrations/source-host/index.js', async (original) =>
  (await import('../helpers/cleanup-source.js')).mockedSourceHost(
    await original<typeof import('../../src/integrations/source-host/index.js')>(),
  ),
);

let projectId: string;
let ownerId: string;
let token: string;

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  plantSource(projectId, {
    dev: ['b'.repeat(40), 'c'.repeat(40)],
    main: ['b'.repeat(40), 'c'.repeat(40)],
  });
  token = await userToken(ownerId);
});

const call = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
  const res = await api(token, method, path, body);
  return { status: res.status, body: res.body as Doc };
};
const codes = (res: { body: Doc }): string[] =>
  (res.body.error?.refusals ?? []).map((r: Doc) => r.code);
const red = (rating: 'low' | 'medium' | 'high') => ({
  kind: 'red',
  check: 'verify',
  where: 'scripts/check-copy-budget.mjs',
  detail: 'copy budget over by 12 lines',
  impact: { type: 'config', rating, reason: 'a budget gate, the app is untouched' },
});
const debts = (body: unknown) => call('POST', `/api/projects/${projectId}/debts`, body);
const ledger = () => call('GET', `/api/projects/${projectId}/debts`);
const reportCleanup = (body: Doc) =>
  call('POST', `/api/projects/${projectId}/cleanup-reports`, {
    base: { branch: 'dev', sha: 'c'.repeat(40) },
    result: 'green',
    cleared: [],
    remains: [],
    ...body,
  });

// ISS-814 (fire d496a69e, 2026-10-30): a cleanup session ended its turn "waiting on the merge check",
// completed, and its fire read `success` with no report behind it, so every change rated high stayed
// held with nothing saying why. A cleanup fire ends with its report posted or failed, naming the gap.
describe('a cleanup fire whose session completes (BC-9, ISS-814)', () => {
  async function liveFire(
    on?: string,
  ): Promise<{ fireId: string; sessionId: string; scheduleId: string }> {
    // ISS-1049: a window exists only where the project turned one on
    const schedule = { id: on ?? (await turnCleanupWindowOn(projectId, ownerId)) };
    await debts({ items: [red('low')] });
    const [run] = await rows<{ id: string }>(sql`
      INSERT INTO pipeline_runs (project_id, kind, status, started_at, metadata)
      VALUES (${projectId}, 'system', 'running', now(), '{}'::jsonb) RETURNING id`);
    const [session] = await rows<{ id: string }>(sql`
      INSERT INTO agent_sessions (project_id, pipeline_run_id, kind, status)
      VALUES (${projectId}, ${run?.id}, 'chat', 'running') RETURNING id`);
    const [fire] = await rows<{ id: string }>(sql`
      INSERT INTO schedule_runs (schedule_id, project_id, trigger, status, session_id, started_at)
      VALUES (${schedule.id}, ${projectId}, 'manual', 'running', ${session?.id}, now()) RETURNING id`);
    if (!fire || !session) throw new Error('no cleanup fire was opened');
    return { fireId: fire.id, sessionId: session.id, scheduleId: schedule.id };
  }
  const complete = (sessionId: string) =>
    transitionSessions(db, {
      to: 'completed',
      set: { updatedAt: new Date() },
      where: eq(agentSessions.id, sessionId),
      reason: 'its turn ended',
      actor: { type: 'system' },
      source: 'fast-delivery-e2e',
    });
  /**
   * A report naming every open debt as remaining, which is the whole shape a report owes: red, or
   * green once each of them is carried, as a report's result follows from what it leaves (BC-10).
   */
  const reportFor = async (body: Doc) => {
    const open = (await ledger()).body.open as Doc[];
    if (body.result === 'green') {
      for (const d of open) {
        const carried = await call('POST', `/api/projects/${projectId}/debts/${d.id}/carry`, {
          trades: 'the check stays red',
          costs: 'nothing in this test',
          endsWhen: 'the test ends',
        });
        expect(carried.status, JSON.stringify(carried.body)).toBe(200);
      }
    }
    return reportCleanup({
      result: 'red',
      remains: open.map((d) => ({ debt: d.id, why: 'left for later' })),
      ...body,
    });
  };
  const fireRow = async (fireId: string) =>
    (
      await rows<{ status: string; error: string | null }>(
        sql`SELECT status, error FROM schedule_runs WHERE id = ${fireId}`,
      )
    )[0];

  it('is failed, naming the report it did not post, when the run ends its turn without one', async () => {
    const { fireId, sessionId } = await liveFire();
    await complete(sessionId);
    const fire = await fireRow(fireId);
    expect(fire?.status, 'a cleanup fire with no report settled as a success').toBe('failed');
    expect(fire?.error).toContain('ended without a report');
    expect(fire?.error).toContain(fireId);
  });

  it('succeeds once a report names the fire, red as well as green', async () => {
    for (const result of ['green', 'red'] as const) {
      const { fireId, sessionId } = await liveFire();
      const posted = await reportFor({ fire: fireId, result });
      expect([posted.status, codes(posted)]).toEqual([201, []]);
      await complete(sessionId);
      expect(await fireRow(fireId)).toMatchObject({ status: 'success', error: null });
    }
  });

  it('is not answered by a report that names no fire, or another one', async () => {
    const other = await liveFire();
    const { fireId, sessionId } = await liveFire();
    expect((await reportFor({})).status).toBe(201);
    expect((await reportFor({ fire: other.fireId })).status).toBe(201);
    await complete(sessionId);
    expect((await fireRow(fireId))?.status).toBe('failed');
  });

  // ISS-1058: forge's window fired 2026-11-06 18:00Z and its row read only "next run tomorrow" and the
  // 11-04 report, though the run was going, and its 11-05 run had ended with no report at all
  it('reads on the ledger as running while it runs, then as ended with no report, then as reported', async () => {
    const { fireId, sessionId, scheduleId } = await liveFire();
    const running = (await ledger()).body.window.lastRun;
    expect(running).toMatchObject({ status: 'running', finishedAt: null, reported: false });
    expect(Date.parse(running.startedAt)).not.toBeNaN();
    await complete(sessionId);
    const ended = (await ledger()).body.window.lastRun;
    expect(ended).toMatchObject({ status: 'failed', reported: false });
    expect(ended.error).toContain('ended without a report');
    expect(ended.finishedAt).not.toBeNull();
    const next = await liveFire(scheduleId);
    expect((await reportFor({ fire: next.fireId, result: 'red' })).status).toBe(201);
    await complete(next.sessionId);
    expect((await ledger()).body.window.lastRun).toMatchObject({
      status: 'success',
      reported: true,
      error: null,
    });
    expect(fireId).not.toBe(next.fireId);
  });

  // FB-1506: a cleanup run whose box went down read only "heartbeat_timeout", gave no id to report it
  // by, and a report filed later for it changed only its reported mark: no time, no commit
  it('failed for silence, it names its box going down and its id, and a later report shows when and at which commit', async () => {
    const { fireId, sessionId, scheduleId } = await liveFire();
    const boxId = await createTestDevice(ownerId, { name: 'gwork-box', status: 'offline' });
    await db.execute(sql`
      UPDATE agent_sessions SET device_id = ${boxId}, last_heartbeat_at = now() - interval '20 minutes'
       WHERE id = ${sessionId}`);
    await db.execute(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source, created_at)
      VALUES ('device', ${boxId}, 'online', 'offline', 'system', 'agent', 'presence', now() - interval '15 minutes')`);
    await transitionSessions(db, {
      to: 'failed',
      set: { failureReason: 'heartbeat_timeout', updatedAt: new Date() },
      where: eq(agentSessions.id, sessionId),
      reason: 'heartbeat_timeout',
      actor: { type: 'sweeper' },
      source: 'loop-monitor',
    });
    const ended = (await ledger()).body.window.lastRun;
    expect(ended).toMatchObject({
      id: fireId,
      status: 'failed',
      reported: false,
      lateReport: null,
    });
    expect(ended.error).toMatch(/^heartbeat_timeout/);
    expect(ended.error).toContain('its box gwork-box went offline at');
    expect(ended.error).toContain('still out of contact');
    // the next fire's brief names the run whose work is still to be closed out
    const next = await liveFire(scheduleId);
    const plan = await cleanupFirePlan({ projectId, fireId: next.fireId });
    expect(plan.kind === 'run' ? plan.prompt : plan.kind).toContain(
      `The cleanup run ${fireId} ended at`,
    );
    // the next fire stands aside so the window's last run is the silent one again
    await db.execute(sql`DELETE FROM schedule_runs WHERE id = ${next.fireId}`);
    expect((await reportFor({ fire: fireId, result: 'red' })).status).toBe(201);
    const late = (await ledger()).body.window.lastRun;
    expect(late).toMatchObject({ id: fireId, status: 'failed', reported: true });
    expect(late.error).toContain('its box gwork-box went offline');
    expect(late.lateReport).toMatchObject({ branch: 'dev', commit: 'c'.repeat(40) });
    expect(Date.parse(late.lateReport.at)).toBeGreaterThan(Date.parse(late.finishedAt));
    const after = await cleanupFirePlan({ projectId, fireId: next.fireId });
    expect(after.kind === 'run' ? after.prompt : '').not.toContain(fireId);
  });
});
