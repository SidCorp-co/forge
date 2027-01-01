/**
 * REQ-148 BC-2 (ISS-2404 c4): a builder slot left free beside a waiting queue for more than 10 minutes
 * prompts the master, even on a board whose rows are the ones its last prompt was about; the same free
 * slot prompts nothing again, a slot freeing later prompts again 10 minutes on, and every slot in use
 * prompts nothing. Judged at 0.4.0-dev.1197: the wake reached the box, and the verdict answered it with
 * no prompt ('its last nudge read ran'), since nothing in the owed work had moved.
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
  say: (b: Doc) => Promise<Reply>;
};
let ownerId = '';

async function board(): Promise<Board> {
  const { app } = await import('../../src/index.js');
  const { mintPat } = await import('../../src/credentials/pat.js');
  const projectId = (await createTestProject(ownerId)).id;
  const deviceId = await createTestDevice(ownerId, { maxSubagents: 4 });
  const runnerId = await bindTestRunner(projectId, deviceId);
  await declareControls(projectId, ownerId, { delivery: { builders: { max: 3 } } as never });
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
  for (const n of [1, 2]) {
    await createTestIssue(projectId, ownerId, n, {
      status: 'open',
      createdAt: new Date(Date.now() - 3 * 3_600_000),
    });
  }
  return {
    projectId,
    runnerId,
    deviceId,
    say: (body) => say('box', 'POST', '/api/devices/me/master-session/verdict', body),
  };
}

/** A builder run on the board's box, live or ended `minutesAgo`. */
async function builder(b: Board, minutesAgo: number | null): Promise<string> {
  const run = randomUUID();
  await db.execute(sql`INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, metadata)
    VALUES (${run}, ${b.projectId}, 'interactive', 'running', now(), '{}'::jsonb)`);
  const rows = (await db.execute(sql`
    INSERT INTO agent_sessions (project_id, pipeline_run_id, device_id, kind, status, started_at)
    VALUES (${b.projectId}, ${run}, ${b.deviceId}, ${RUN_SESSION_KIND}, 'running', now() - interval '4 hours')
    RETURNING id::text AS id`)) as unknown as { id: string }[];
  const id = String(rows[0]?.id);
  if (minutesAgo !== null) await end(id, minutesAgo);
  return id;
}

/** Ended `minutesAgo`: written as the kernel writes a status, since the test stands in for it. */
async function end(sessionId: string, minutesAgo: number): Promise<void> {
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  await withKernelMarker(db, (tx) =>
    tx.execute(sql`UPDATE agent_sessions SET status = 'completed',
      updated_at = now() - make_interval(mins => ${minutesAgo}) WHERE id = ${sessionId}`),
  );
}

/** The verdict on a live pane the box last prompted about `last`, whose turn since then ran. */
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

    // the master refills one slot: a count rising frees nothing, so the same stretch stays quiet
    const second = await builder(b, null);
    const refilled = await judged(b, eleven.digest);
    expect(refilled.prompted, refilled.because).toBe(false);

    // 2 of 3 drops to 1 of 3: quiet as it drops, prompted 10 minutes on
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
});
