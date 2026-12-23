/**
 * ISS-1639 (epod 2026-12-06): a stood-down project's master is refused a replacement by name, the
 * stall and the system read say stood_down, the runner's stand-down and stand-up reach core, and the
 * empty runs a stand-down left are closed.
 *
 * @direct-test-of packages/core/src/support/keep-moving.ts
 * @direct-test-of packages/core/src/support/stall.ts
 * @direct-test-of packages/core/src/support/system-read.ts
 * @direct-test-of packages/core/src/masters/stand-down.ts
 * @direct-test-of packages/core/src/pipeline/stood-down-reap.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { withKernelMarker } from '../../src/db/kernel-marker.js';
import { reapStoodDownEmptyRuns } from '../../src/pipeline/index.js';
import { forgetStalls, refreshStalls } from '../../src/support/stall.js';
import { api } from '../helpers/api.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

const w = new SupportWorld();
let admin = '';

beforeAll(async () => {
  await w.start();
  await w.bind();
  admin = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, admin, 'admin');
  const viewer = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, viewer, 'viewer');
  const namespace = new URL((w.chat as unknown as { serverUrl: string }).serverUrl).host;
  for (const [member, userId] of [
    [w.chat.alice, admin],
    [w.chat.bob, viewer],
  ] as const) {
    await db.execute(sql`
      INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
      VALUES ('rocketchat', ${namespace}, ${member.userId}, ${member.username}, ${userId}, 'channel_email_match')`);
  }
}, 120_000);

afterAll(() => w.stop());

type Out = Record<string, unknown>;

/** `who` writes `text`; the session runs the acts `then` makes of its message, and every forge note it was handed is kept. */
async function sessionDoes(
  text: string,
  then: (
    m: { thread: string; message: string },
    act: (a: Out) => Promise<unknown>,
  ) => Promise<void>,
  who: 'alice' | 'bob' = 'alice',
): Promise<{ notes: string[] }> {
  await w.settleWarm();
  const notes: string[] = [];
  let done = false;
  w.box.model = async (turn, act) => {
    for (const m of turn.messages) {
      if (m.from === 'forge') {
        notes.push(m.text);
        continue;
      }
      if (typeof m.from === 'string' || done || !m.text.includes(text) || !m.message) continue;
      await then({ thread: m.thread, message: m.message }, act as (a: Out) => Promise<unknown>);
      done = true;
    }
  };
  await w.chat.say(w.chat[who], text);
  await expect.poll(() => done, { timeout: 20_000 }).toBe(true);
  return { notes };
}

/** What a box that was told to stand a master down sends with its verdict: no pane, the owner's stand-down. */
const stoodDownFacts = (agoSeconds: number): Out => ({
  restarting: null,
  terminal: true,
  standing: 'stood_down',
  standDown: {
    by: 'chuongld',
    why: 'four writes to the release path are outstanding',
    agoSeconds,
  },
  pane: 'absent',
  capability: null,
  serversReadable: null,
  work: { poolWaits: false, jobPanes: 0 },
  conversation: { id: null, transcript: 'absent', elsewhere: 'none' },
  placement: null,
  holding: { kind: 'nothing' },
  turn: { kind: 'unknown' },
  idle: {
    noWorkForSeconds: null,
    pane: null,
    children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
  },
  limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
  nudge: { last: null, since: 'unreported' },
});

/** A system run no issue and no job holds, begun `agoMinutes` ago, with a session beating `beatMinutesAgo` ago where one is named. */
async function systemRun(
  agoMinutes: number,
  beatMinutesAgo: number | null = null,
): Promise<string> {
  const runId = randomUUID();
  await withKernelMarker(db, async (tx) => {
    await tx.execute(sql`
      INSERT INTO pipeline_runs (id, project_id, kind, status, started_at)
      VALUES (${runId}, ${w.projectId}, 'system', 'running', now() - make_interval(mins => ${agoMinutes}))`);
    if (beatMinutesAgo !== null) {
      await tx.execute(sql`
        INSERT INTO agent_sessions (id, project_id, pipeline_run_id, kind, status, started_at, last_heartbeat_at, created_at)
        VALUES (${randomUUID()}, ${w.projectId}, ${runId}, 'pipeline', 'running',
                now() - make_interval(mins => ${agoMinutes}), now() - make_interval(mins => ${beatMinutesAgo}),
                now() - make_interval(mins => ${agoMinutes}))`);
    }
  });
  return runId;
}

describe('ISS-1639 (epod 2026-12-06): a replacement asked of a stood-down project is refused by name and queues no run', () => {
  it('names who stood it down, when and why; reads stood_down, not driver_gone; reaps the empty runs it left', async () => {
    // gone, and work waits on it: without the stand-down this very call wakes the box (see above)
    await withKernelMarker(db, (tx) =>
      tx.execute(
        sql`UPDATE agent_sessions SET status = 'completed' WHERE kind = 'master' AND project_id = ${w.projectId}::uuid AND status IN ('queued', 'running', 'idle')`,
      ),
    );
    await sessionDoes('Take the order sync now please', async ({ thread }, act) => {
      await act({ action: 'keep_moving', thread, do: 'nudge', text: 'Take the order sync now.' });
    });
    const [runner] = await rows<{ id: string }>(
      sql`SELECT id FROM runners WHERE project_id = ${w.projectId}::uuid LIMIT 1`,
    );
    const stood = await api(w.box.token, 'POST', '/api/devices/me/master-session/verdict', {
      projectId: w.projectId,
      runnerId: runner?.id,
      facts: stoodDownFacts(3600),
    });
    expect(stood.status, JSON.stringify(stood.body)).toBeLessThan(300);

    const runsBefore = (
      await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM pipeline_runs WHERE metadata->>'source' IS DISTINCT FROM 'conversation.roomReceiver'`,
      )
    )[0]?.n;
    let out: Out = {};
    await sessionDoes('Place a master for the order sync', async ({ thread }, act) => {
      out = (await act({ action: 'keep_moving', thread, do: 'replace_master' })) as Out;
    });
    expect(refusalCodes(out), JSON.stringify(out)).toContain('SUPPORT_MOVE_STOOD_DOWN');
    expect(JSON.stringify(out)).toMatch(
      /stood down by chuongld at \d{4}-\d\d-\d\dT[\d:.]+Z: four writes to the release path are outstanding; stand-up is the way back/,
    );
    expect(
      (
        await rows<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM pipeline_runs WHERE metadata->>'source' IS DISTINCT FROM 'conversation.roomReceiver'`,
        )
      )[0]?.n,
    ).toBe(runsBefore);

    // the stall reader says why nothing drives the work, and not that the driver is gone
    forgetStalls();
    const kinds = (await refreshStalls(w.projectId)).map((s) => s.kind);
    expect(kinds).toContain('stood_down');
    expect(kinds).not.toContain('driver_gone');

    // the empty runs it left: one no one holds is closed; one a session beats on, one begun before
    // the stand-down and one too young to read empty are not
    const empty = await systemRun(10);
    const beating = await systemRun(10, 0);
    const before = await systemRun(180);
    const young = await systemRun(1);
    expect((await reapStoodDownEmptyRuns()).reaped).toBe(1);
    const status = async (id: string) =>
      (
        await rows<{ status: string }>(sql`SELECT status FROM pipeline_runs WHERE id = ${id}::uuid`)
      )[0]?.status;
    expect(await status(empty)).toBe('cancelled');
    expect([await status(beating), await status(before), await status(young)]).toEqual([
      'running',
      'running',
      'running',
    ]);
    // lifting the stand-down ends the project's claim on this: the box says it proceeds
    const lifted = await api(w.box.token, 'POST', '/api/devices/me/master-session/verdict', {
      projectId: w.projectId,
      runnerId: runner?.id,
      facts: { ...stoodDownFacts(0), standing: 'proceed', standDown: undefined },
    });
    expect(lifted.status, JSON.stringify(lifted.body)).toBeLessThan(300);
    const stale = await systemRun(10);
    expect((await reapStoodDownEmptyRuns()).reaped).toBe(0);
    expect(await status(stale)).toBe('running');
  });
});

describe('ISS-1639 criterion 8: the runner reports a stand-down and a stand-up, and every read says stood_down', () => {
  it('holds the reported stand-down, reads it as liveness stood_down on support.system, and lets go at the stand-up', async () => {
    await withKernelMarker(db, (tx) =>
      tx.execute(sql`DELETE FROM master_stand_downs WHERE project_id = ${w.projectId}::uuid`),
    );
    await withKernelMarker(db, (tx) =>
      tx.execute(
        sql`UPDATE agent_sessions SET status = 'completed' WHERE kind = 'master' AND project_id = ${w.projectId}::uuid AND status IN ('queued', 'running', 'idle')`,
      ),
    );
    const read = async () => {
      let out: Out = {};
      await sessionDoes('Is the sync work being driven?', async (_m, act) => {
        out = (await act({ action: 'system' })) as Out;
      });
      return (out.structuredContent ?? out) as {
        master: { liveness: string; standDown: Out | null };
      };
    };
    expect((await read()).master.liveness).toBe('gone');

    const down = await api(w.box.token, 'POST', '/api/devices/me/master-standing', {
      op: 'down',
      projectId: w.projectId,
      by: 'chuongld',
      why: 'four writes to the release path are outstanding',
    });
    expect(down.status, JSON.stringify(down.body)).toBeLessThan(300);
    const stood = (await read()).master;
    expect(stood.liveness).toBe('stood_down');
    expect(stood.standDown).toMatchObject({ by: 'chuongld' });

    const up = await api(w.box.token, 'POST', '/api/devices/me/master-standing', {
      op: 'up',
      projectId: w.projectId,
    });
    expect(up.status, JSON.stringify(up.body)).toBeLessThan(300);
    expect((await read()).master.liveness).toBe('gone');
    // a stand-down with no reason is refused by name, nothing is recorded
    const bare = await api(w.box.token, 'POST', '/api/devices/me/master-standing', {
      op: 'down',
      projectId: w.projectId,
      by: 'chuongld',
    });
    expect(bare.status).toBe(400);
  });
});
