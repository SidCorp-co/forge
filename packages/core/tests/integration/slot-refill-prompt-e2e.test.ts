/**
 * REQ-148 BC-2 (ISS-2404 c4): a free builder slot beside waiting rows prompts the master once per stretch.
 *
 * @direct-test-of packages/core/src/slot-refill-sweep.ts
 * @direct-test-of packages/core/src/devices/slot-stretch.ts
 * @direct-test-of packages/core/src/masters/owed-slot-shortfall.ts
 */

import { randomUUID } from 'node:crypto';
import { RUN_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  closeWorld,
  type Doc,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import { api, userToken } from '../helpers/api.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';
import { declareControls } from '../helpers/project-controls.js';

type Board = {
  projectId: string;
  runnerId: string;
  deviceId: string;
  issues: string[];
  say: (b: Doc) => Promise<Reply>;
};
let ownerId = '';

async function board(
  shape: { slots: number; max: number; rows: number } = { slots: 4, max: 3, rows: 2 },
): Promise<Board> {
  const { app } = await import('../../src/index.js');
  const { mintPat } = await import('../../src/credentials/pat.js');
  const projectId = (await createTestProject(ownerId)).id;
  const deviceId = await createTestDevice(ownerId, { maxSubagents: shape.slots });
  const runnerId = await bindTestRunner(projectId, deviceId);
  await declareControls(projectId, ownerId, {
    delivery: { builders: { max: shape.max } } as never,
  });
  const token = (
    await mintPat({
      permissions: ['*'],
      userId: ownerId,
      name: `box-${projectId.slice(0, 8)}`,
      deviceId,
      projectIds: [projectId],
    })
  ).plaintext;
  const say = requester(app, { box: token });
  ok(
    await say('box', 'POST', '/api/devices/me/master-session', {
      projectId,
      name: `master-${projectId.slice(0, 8)}`,
      maxJobPanes: 1,
    }),
  );
  await db.execute(sql`UPDATE agent_sessions SET started_at = now() - interval '3 hours'
    WHERE project_id = ${projectId} AND kind = 'master'`);
  const issues: string[] = [];
  for (let n = 1; n <= shape.rows; n += 1) {
    const createdAt = new Date(Date.now() - 3 * 3_600_000);
    issues.push((await createTestIssue(projectId, ownerId, n, { status: 'open', createdAt })).id);
  }
  return {
    projectId,
    runnerId,
    deviceId,
    issues,
    say: (body) => say('box', 'POST', '/api/devices/me/master-session/verdict', body),
  };
}

async function builder(b: Board, minutesAgo: number | null, role = ''): Promise<string> {
  const run = randomUUID();
  const metadata = JSON.stringify(role ? { role } : {});
  await db.execute(sql`INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, metadata)
    VALUES (${run}, ${b.projectId}, 'interactive', 'running', now(), ${metadata}::jsonb)`);
  const rows = (await db.execute(sql`
    INSERT INTO agent_sessions (project_id, pipeline_run_id, device_id, kind, status, started_at)
    VALUES (${b.projectId}, ${run}, ${b.deviceId}, ${RUN_SESSION_KIND}, 'running', now() - interval '4 hours')
    RETURNING id::text AS id`)) as unknown as { id: string }[];
  const id = String(rows[0]?.id);
  if (minutesAgo !== null) await end(id, minutesAgo);
  return id;
}

async function end(sessionId: string, minutesAgo: number): Promise<void> {
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  await withKernelMarker(db, (tx) =>
    tx.execute(sql`UPDATE agent_sessions SET status = 'completed',
      updated_at = now() - make_interval(mins => ${minutesAgo}) WHERE id = ${sessionId}`),
  );
}

async function judged(b: Board, last: string | null) {
  const { resetOwedCache } = await import('../../src/masters/owed-cache.js');
  const { refreshBoxSlots } = await import('../../src/devices/run-slots-work.js');
  resetOwedCache();
  await refreshBoxSlots(b.deviceId);
  const answer = ok(
    await b.say({
      projectId: b.projectId,
      runnerId: b.runnerId,
      facts: {
        restarting: null,
        terminal: true,
        standing: 'proceed',
        pane: 'alive',
        capability: 'current',
        serversReadable: true,
        work: { poolWaits: false, jobPanes: 0 },
        conversation: { id: 'conv-1', transcript: 'present', elsewhere: 'none' },
        placement: null,
        holding: { kind: 'nothing' },
        turn: { kind: 'ended' },
        idle: {
          noWorkForSeconds: 0,
          pane: null,
          children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
        },
        limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
        nudge: { last: last ? { digest: last, agoSeconds: 60 } : null, since: 'ran' },
      },
    }),
  );
  return {
    prompted: answer.verdict.nudge as boolean,
    because: String(answer.verdict.because ?? JSON.stringify(answer.verdict)),
    digest: answer.work.digest as string,
    said: answer.work.nudge as string,
  };
}

/** A decision of the master holding the issue to a date, as ISS-2287 and ISS-2415 were held on 1201. */
async function holdToDate(issueId: string): Promise<void> {
  const res = await api(await userToken(ownerId), 'POST', `/api/issues/${issueId}/events`, {
    kind: 'decision',
    contract: 1,
    fields: [
      { key: 'decision', value: 'Not dispatched until the qa run' },
      { key: 'why', value: 'Waits only on its date: that qa run' },
      { key: 'until', value: '2099-01-02T06:00Z' },
    ],
  });
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
}

/** A finished pass after the holds: each one is read, as on 1201 where passes ended hours after them. */
const passReadsTheHolds = (b: Board) =>
  db.execute(sql`INSERT INTO master_passes (project_id, master_session_id, verb, started_at, ended_at)
    SELECT ${b.projectId}, s.id, 'dispatch', now(), now() FROM agent_sessions s
     WHERE s.project_id = ${b.projectId} AND s.kind = 'master' LIMIT 1`);

async function sweptWakes(b: Board): Promise<number> {
  const { sweepSlotRefill, forgetShortfalls } = await import('../../src/slot-refill-sweep.js');
  const { refreshBoxSlots } = await import('../../src/devices/run-slots-work.js');
  const { deviceRoom, roomManager } = await import('../../src/lib/rooms.js');
  forgetShortfalls();
  await refreshBoxSlots(b.deviceId);
  const heard: string[] = [];
  roomManager.subscribe(
    { readyState: 1, send: (raw: string) => heard.push(raw) } as never,
    deviceRoom(b.deviceId),
  );
  await sweepSlotRefill();
  return heard.filter((h) => h.includes(b.projectId) && h.includes('master.wake')).length;
}

const JUDGED = { slots: 8, max: 10, rows: 2 };

const FREE =
  /(\d) of 3 builder runs of its max are in use while 2 admissible rows wait, and a slot has stood free for (\d+) minutes/;

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('a free builder slot beside a waiting queue prompts the master (REQ-148 BC-2, ISS-2404 c4)', () => {
  it('1 of 3 beside 2 waiting: quiet at 9 minutes, prompted once past 10 on the same board, quiet on the next tick', async () => {
    const b = await board();
    await builder(b, null);
    const freed = [await builder(b, 9), await builder(b, 9)];
    const first = await judged(b, null);
    expect(first.prompted, first.because).toBe(true);
    expect(first.said).not.toMatch(FREE);

    const nine = await judged(b, first.digest);
    expect(nine.prompted, nine.because).toBe(false);

    for (const id of freed) await end(id, 11);
    const eleven = await judged(b, first.digest);
    expect(eleven.prompted, `the same board past 10 minutes: ${eleven.because}`).toBe(true);
    expect(eleven.said).toMatch(FREE);
    expect(eleven.said.match(FREE)?.slice(1)).toEqual(['1', '11']);

    const again = await judged(b, eleven.digest);
    expect(again.prompted, `nothing changed since that prompt: ${again.because}`).toBe(false);

    const second = await builder(b, null);
    const refilled = await judged(b, eleven.digest);
    expect(refilled.prompted, refilled.because).toBe(false);

    await end(second, 0);
    const dropped = await judged(b, eleven.digest);
    expect(dropped.prompted, dropped.because).toBe(false);
    await end(second, 11);
    const later = await judged(b, eleven.digest);
    expect(later.prompted, `a builder ended and its slot stood free: ${later.because}`).toBe(true);
    expect(later.said.match(FREE)?.slice(1)).toEqual(['1', '11']);
  });

  it('3 of 3 builders beside a waiting queue prompts nothing at 30 minutes', async () => {
    const b = await board();
    for (let n = 0; n < 3; n += 1) await builder(b, null);
    await end(await builder(b, null), 30);
    const first = await judged(b, null);
    expect(first.said).not.toMatch(/a slot has stood free/);
    const next = await judged(b, first.digest);
    expect(next.prompted, next.because).toBe(false);
  });

  it('the sweep wakes the box once per stretch', async () => {
    const b = await board();
    await builder(b, null);
    await builder(b, 11);
    const { sweepSlotRefill, forgetShortfalls } = await import('../../src/slot-refill-sweep.js');
    const { refreshBoxSlots } = await import('../../src/devices/run-slots-work.js');
    const { deviceRoom, roomManager } = await import('../../src/lib/rooms.js');
    forgetShortfalls();
    await refreshBoxSlots(b.deviceId);
    const heard: string[] = [];
    roomManager.subscribe(
      { readyState: 1, send: (raw: string) => heard.push(raw) } as never,
      deviceRoom(b.deviceId),
    );
    expect((await sweepSlotRefill()).woken).toBeGreaterThanOrEqual(1);
    const wakes = () => heard.filter((h) => h.includes(b.projectId) && h.includes('master.wake'));
    expect(wakes()).toHaveLength(1);
    await sweepSlotRefill();
    expect(wakes(), 'the same stretch wakes no box twice').toHaveLength(1);
  });

  describe('the board the live judge read on 0.4.0-dev.1201: 1 builder and 1 judge run live, the last builder ended 14 minutes ago', () => {
    const LINE = /(\d) of \d+ builder runs of its max are in use while (\d) admissible rows? waits?, and a slot has stood free for (\d+) minutes/;

    async function judgedBoard(rows = JUDGED.rows) {
      const b = await board({ ...JUDGED, rows });
      await builder(b, null);
      await builder(b, null, 'forge:qa');
      await builder(b, 14);
      return b;
    }

    it('two open rows no decision holds: the line, and the sweep wakes the box', async () => {
      const b = await judgedBoard();
      const read = await judged(b, null);
      expect(read.said.match(LINE)?.slice(1), read.said).toEqual(['1', '2', '14']);
      expect(await sweptWakes(b)).toBe(1);
    });

    it('two rows held to a date a finished pass read, as ISS-2287 and ISS-2415 were: no line, and the sweep wakes no box', async () => {
      const b = await judgedBoard();
      for (const id of b.issues) await holdToDate(id);
      await passReadsTheHolds(b);
      const read = await judged(b, null);
      expect(read.said).toContain('2 open issues are held by your own decision');
      expect(read.said).not.toMatch(/a slot has stood free/);
      expect(await sweptWakes(b), 'a wake with no line on the board is a no-op').toBe(0);
    });

    it('a row held by a decision no pass has read yet is still owed: the line counts it', async () => {
      const b = await judgedBoard();
      for (const id of b.issues) await holdToDate(id);
      const read = await judged(b, null);
      expect(read.said.match(LINE)?.slice(1), read.said).toEqual(['1', '2', '14']);
      expect(await sweptWakes(b)).toBe(1);
    });

    it('no row waits: no line, and the sweep wakes no box', async () => {
      const b = await judgedBoard(0);
      const read = await judged(b, null);
      expect(read.said).not.toMatch(/a slot has stood free/);
      expect(await sweptWakes(b)).toBe(0);
    });
  });
});
