/**
 * A room agent sees its project's live work and keeps it moving (ISS-1516; owner ruling 2026-12-02,
 * SidCRM room): at 08:46Z on 12-01 a master finished 25 commits and asked a land-or-hold decision only
 * in a cross-session reply; the issue stayed `open` with no park, the master sat blocked 18 hours, and
 * the decider and the owner, asking in the room, were told "no step is running". The room agent now
 * reads the live state in one fresh read (`support.system`), is handed work that stands still on its
 * turn, and keeps work moving with `support.keep_moving`, refused by name where unsafe.
 *
 * @direct-test-of packages/core/src/support/system-read.ts
 * @direct-test-of packages/core/src/support/keep-moving.ts
 * @direct-test-of packages/core/src/support/live-work-act.ts
 * @direct-test-of packages/core/src/support/stall.ts
 * @direct-test-of packages/core/src/support/stall-wake.ts
 * @direct-test-of packages/core/src/jobs/restart-stalled.ts
 * @direct-test-of packages/core/src/support/live-ports.ts
 * @direct-test-of packages/core/src/support-ports.ts
 * @direct-test-of packages/core/src/runs/snapshot-read.ts
 * @direct-test-of packages/core/src/support/prompt.ts
 * @direct-test-of packages/core/src/support/session-routes.ts
 * @direct-test-of packages/core/src/jobs/held-read.ts
 * @direct-test-of packages/core/src/issues/unlanded-read.ts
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
import { handStalls, wakeOnStalls } from '../../src/support/stall-wake.js';
import { roomsHoldingSessions } from '../../src/support/store.js';
import { api } from '../helpers/api.js';
import { addProjectMember, createTestIssue, createTestUser, rows } from '../helpers/factories.js';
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

const asksCount = async () =>
  Number((await rows<{ n: string }>(sql`SELECT count(*)::int AS n FROM cases`))[0]?.n);

let nextSeq = 950;
/** A held job on an issue of its own (one open run an issue), held `heldAgoMs` ago. */
const heldJob = async (heldAgoMs: number, autoRelease = false): Promise<string> => {
  const issue = await createTestIssue(w.projectId, w.ownerId, nextSeq++, {
    status: 'in_progress',
    createdAt: new Date(),
  });
  const runId = randomUUID();
  const jobId = randomUUID();
  const heldAt = new Date(Date.now() - heldAgoMs).toISOString();
  await withKernelMarker(db, async (tx) => {
    await tx.execute(sql`
      INSERT INTO pipeline_runs (id, project_id, issue_id, kind, status)
      VALUES (${runId}, ${w.projectId}, ${issue.id}, 'issue', 'running')`);
    await tx.execute(sql`
      INSERT INTO jobs (id, project_id, issue_id, pipeline_run_id, created_by, type, status, payload, queued_at)
      VALUES (${jobId}, ${w.projectId}, ${issue.id}, ${runId}, ${w.ownerId}, 'code', 'held',
              ${JSON.stringify({ __hold: { reason: 'retry_rounds_exhausted', heldAt, autoRelease } })}::jsonb,
              ${heldAt})`);
  });
  return jobId;
};

describe('ISS-1516: a room agent reads its project’s live work, fresh, and names what it could not read', () => {
  it('reads the driver gone, a built branch with a failed check, a held job and the parts it could not make', async () => {
    const built = await createTestIssue(w.projectId, w.ownerId, 901, {
      status: 'in_progress',
      createdAt: new Date(),
    });
    const head = 'a'.repeat(40);
    await db.execute(sql`
      INSERT INTO issue_work_state (issue_id, step, step_started_at, branch, head_sha)
      VALUES (${built.id}, 'build', now() - interval '3 hours', 'iss901/build', ${head})`);
    await db.execute(sql`
      INSERT INTO issue_check_runs (id, issue_id, kind, name, scope, command, result, duration_ms, started_at, head_sha, via, recorded_by)
      VALUES (${randomUUID()}, ${built.id}, 'tests', 'unit', 'changed', 'pnpm test', 'fail', 900, now(), ${head}, 'report', ${w.ownerId})`);
    const job = await heldJob(40 * 60_000);
    let read: Out = {};
    await sessionDoes('Where is the sync work?', async (_m, act) => {
      read = (await act({ action: 'system' })) as Out;
    });
    const value = (read.structuredContent ?? read) as Out;
    expect(JSON.stringify(read)).not.toContain('refusals');
    expect(value).toMatchObject({
      master: { liveness: 'gone' },
      unlanded: [
        {
          issue: 'ISS-901',
          step: 'build',
          branch: 'iss901/build',
          head: head.slice(0, 12),
          gate: { result: 'failed', recorded: 1, failed: 1 },
        },
      ],
      held: [{ job, reason: 'retry_rounds_exhausted', releasesItself: false }],
      stallAfterMinutes: 30,
    });
    // a part that could not be made is named with why, never left out or answered from an earlier turn
    const unread = (value.unread as { part: string; why: string }[]).map((u) => u.part).sort();
    expect(unread).toEqual(['deploys', 'errors']);
    expect(String(value.say)).toContain('never name a master');
  });

  it('reads it again fresh: a master that now lives and a ledger that moved show in the next read', async () => {
    const token = w.box.token;
    const declared = await api(token, 'POST', '/api/devices/me/master-session', {
      projectId: w.projectId,
      name: 'the-driver',
      maxJobPanes: 1,
    });
    expect(declared.status, JSON.stringify(declared.body)).toBeLessThan(300);
    let read: Out = {};
    await sessionDoes('Is anything running now?', async (_m, act) => {
      read = (await act({ action: 'system' })) as Out;
    });
    const value = (read.structuredContent ?? read) as Out;
    expect(JSON.stringify(value.unread), JSON.stringify(value)).not.toContain('master');
    expect((value.master as Out).liveness).not.toBe('gone');
  });
});

describe('ISS-1516: work that stands still is handed to the agent before anyone asks', () => {
  it('hands a held job and an unanswered ask past the threshold on the turn head, and hands none while nothing stands', async () => {
    // control: nothing has stood still 30 minutes yet (the held job of the first test is 40 minutes old, so put it back first)
    await withKernelMarker(db, (tx) =>
      tx.execute(sql`UPDATE jobs SET status = 'cancelled' WHERE status = 'held'`),
    );
    await db.execute(sql`DELETE FROM cases`);
    forgetStalls();
    await refreshStalls(w.projectId);
    const calm = await sessionDoes('Is it moving at all?', async () => {});
    expect(calm.notes.filter((n) => n.includes('made no progress'))).toEqual([]);

    await heldJob(45 * 60_000);
    // a turn never waits on the read: the stalls kept from the last read are what it is handed
    expect((await refreshStalls(w.projectId)).map((s) => s.kind)).toEqual(['job_held']);
    const stalled = await sessionDoes('Anything new on the order sync?', async () => {});
    const note = stalled.notes.find((n) => n.includes('made no progress'));
    expect(note, JSON.stringify(stalled.notes)).toBeDefined();
    expect(note).toContain('work is held and waits to be put back');
    expect(note).toContain('support.keep_moving { do: redispatch, job, message }');
    expect(note).toContain('speak as one team: never name a master, a run, a tool or a hand-off');
    expect(note).toContain('apologise once at most');
  });
});

describe('ISS-1516: the agent keeps the work moving, each act refused by name where unsafe', () => {
  it('nudges the driver: a case waiting on it is recorded, the wake is on the outbox, and nothing is posted', async () => {
    const before = await asksCount();
    let out: Out = {};
    await sessionDoes('Please get the sync work going again', async ({ thread }, act) => {
      out = (await act({
        action: 'keep_moving',
        thread,
        do: 'nudge',
        text: 'Land the finished sync work or say what blocks it.',
      })) as Out;
    });
    expect(out, JSON.stringify(out)).toMatchObject({ done: 'nudge' });
    expect(await asksCount()).toBe(before + 1);
    const [ask] = await rows<{ question: string; id: string }>(
      sql`SELECT case_id AS id, body AS question FROM case_messages ORDER BY created_at DESC LIMIT 1`,
    );
    expect(ask?.question).toContain('Keep this work moving: Land the finished sync work');
    const events = await rows<{ payload: { caseId: string } }>(
      sql`SELECT payload FROM pipeline_outbox WHERE type = 'case.seatWoken' AND payload->>'caseId' = ${ask?.id ?? ''} AND payload->'seat'->>'role' = 'master'`,
    );
    expect(events).toHaveLength(1);
    expect(String(out.next)).toContain('never name a master');
  });

  it('hands over a decision the room made, cited by the member who made it, as not the decider’s go', async () => {
    let out: Out = {};
    await sessionDoes('Land it today, we decided', async ({ thread, message }, act) => {
      out = (await act({
        action: 'keep_moving',
        thread,
        do: 'decision',
        text: 'Land the finished work today.',
        message,
      })) as Out;
    });
    expect(out, JSON.stringify(out)).toMatchObject({ done: 'decision' });
    const [ask] = await rows<{ question: string }>(
      sql`SELECT body AS question FROM case_messages ORDER BY created_at DESC LIMIT 1`,
    );
    expect(ask?.question).toContain('A decision the room made, by alice');
    expect(ask?.question).toContain('Land the finished work today.');
    expect(ask?.question).toContain(
      'This is not the decider’s go for a production deploy, an irreversible act or any spend',
    );
  });

  it('refuses a decision from a member who may not write to the project, and hands nothing over', async () => {
    const before = await asksCount();
    let out: Out = {};
    await sessionDoes(
      'Deploy it to production now',
      async ({ thread, message }, act) => {
        out = (await act({
          action: 'keep_moving',
          thread,
          do: 'decision',
          text: 'Deploy to production now.',
          message,
        })) as Out;
      },
      'bob',
    );
    expect(refusalCodes(out), JSON.stringify(out)).toContain('PERMISSION_FORBIDDEN');
    expect(await asksCount()).toBe(before);
  });

  it('refuses a password or key in a hand-over, by name, and hands nothing over', async () => {
    const before = await asksCount();
    const outs: Out[] = [];
    await sessionDoes('Here is the login for the server', async ({ thread, message }, act) => {
      for (const text of [
        'Log in with password: hunter2hunter2xyz and restart it',
        'Use the key sk-proj-abcdefghijklmnopqrstuvwx1234567890 to deploy',
      ]) {
        outs.push((await act({ action: 'keep_moving', thread, do: 'nudge', text })) as Out);
        outs.push(
          (await act({ action: 'keep_moving', thread, do: 'decision', text, message })) as Out,
        );
      }
    });
    for (const out of outs)
      expect(refusalCodes(out), JSON.stringify(out)).toContain('SUPPORT_MOVE_CREDENTIAL');
    expect(await asksCount()).toBe(before);
  });

  it('reaches no deploy, no spend and no irreversible act: its `do` takes four values, and any other is refused', async () => {
    let out: Out = {};
    await sessionDoes('Ship it to production', async ({ thread, message }, act) => {
      out = (await act({
        action: 'keep_moving',
        thread,
        do: 'deploy_production',
        text: 'ship it',
        message,
      })) as Out;
    });
    expect(JSON.stringify(out)).toContain('nudge');
    expect(JSON.stringify(out)).toMatch(/replace_master|redispatch/);
    expect(JSON.stringify(out)).not.toContain('"done"');
  });

  it('puts a held job back as the member who asked, and refuses a job that is not held or not the project’s', async () => {
    const job = await heldJob(45 * 60_000);
    const outs: Record<string, Out> = {};
    await sessionDoes('Put the held work back', async ({ thread, message }, act) => {
      const base = { action: 'keep_moving', thread, do: 'redispatch', message };
      outs.unknown = (await act({ ...base, job: randomUUID() })) as Out;
      outs.back = (await act({ ...base, job })) as Out;
      outs.again = (await act({ ...base, job })) as Out;
    });
    expect(refusalCodes(outs.unknown as Out)).toContain('SUPPORT_MOVE_JOB_UNKNOWN');
    expect(outs.back, JSON.stringify(outs.back)).toMatchObject({ done: 'redispatch', job });
    expect(refusalCodes(outs.again as Out)).toContain('SUPPORT_MOVE_JOB_NOT_HELD');
    const [row] = await rows<{ status: string }>(
      sql`SELECT status FROM jobs WHERE id = ${job}::uuid`,
    );
    expect(row?.status).toBe('queued');
  });

  it('refuses a viewer putting a held job back, by the permission it lacks, and leaves it held', async () => {
    const job = await heldJob(45 * 60_000);
    let out: Out = {};
    await sessionDoes(
      'Put the held work back please',
      async ({ thread, message }, act) => {
        out = (await act({ action: 'keep_moving', thread, do: 'redispatch', job, message })) as Out;
      },
      'bob',
    );
    expect(refusalCodes(out), JSON.stringify(out)).toContain('PERMISSION_FORBIDDEN');
    const [row] = await rows<{ status: string }>(
      sql`SELECT status FROM jobs WHERE id = ${job}::uuid`,
    );
    expect(row?.status).toBe('held');
  });

  it('places no driver while one lives, none while no work waits, and wakes the box once one is gone and work waits', async () => {
    const outs: Out[] = [];
    const place = async (text: string) =>
      sessionDoes(text, async ({ thread }, act) => {
        outs.push((await act({ action: 'keep_moving', thread, do: 'replace_master' })) as Out);
      });
    // the driver declared by the second test beats now, so none is placed beside it
    await place('Nothing is running, place one');
    expect(refusalCodes(outs[0] as Out), JSON.stringify(outs[0])).toContain(
      'SUPPORT_MOVE_MASTER_SERVES',
    );
    await withKernelMarker(db, (tx) =>
      tx.execute(
        sql`UPDATE agent_sessions SET status = 'completed' WHERE kind = 'master' AND project_id = ${w.projectId}::uuid`,
      ),
    );
    // gone, and no ask, no admissible issue and no act owed: nothing to place for
    await db.execute(sql`DELETE FROM cases`);
    await place('Place one now please');
    expect(refusalCodes(outs[1] as Out), JSON.stringify(outs[1])).toContain(
      'SUPPORT_MOVE_NOTHING_ADMISSIBLE',
    );
    // gone, and an ask waits on it: the box is woken to place one
    await sessionDoes('Get the sync going', async ({ thread }, act) => {
      await act({ action: 'keep_moving', thread, do: 'nudge', text: 'Take the sync work now.' });
    });
    await place('Place one for the waiting work');
    expect(outs[2], JSON.stringify(outs[2])).toMatchObject({ done: 'replace_master', woke: 1 });
    expect(JSON.stringify(outs[2])).not.toContain('nudge');
  });

  it('records each act on the thread, the refusals too', async () => {
    const acts = await rows<{ kind: string }>(
      sql`SELECT kind FROM support_actions WHERE tool = 'keep_moving'`,
    );
    expect(acts.some((a) => a.kind === 'operation')).toBe(true);
    expect(acts.some((a) => a.kind === 'refused')).toBe(true);
  });
});

describe('FB-924, FB-925: a nudge is said in the keep-moving case that stands', () => {
  // ISS-1577 extra fix (FB-924, FB-925): each nudge opened a case of its own, so the owed count the
  // nudge was meant to clear grew with it; a nudge on an open keep-moving case is said in that case
  it('says a second nudge in the keep-moving case that stands, and opens no second case', async () => {
    const before = await asksCount();
    const outs: Out[] = [];
    await sessionDoes('Is the sync work moving yet?', async ({ thread }, act) => {
      for (const text of ['Still waiting on the sync work.', 'Say what blocks the sync work.']) {
        outs.push((await act({ action: 'keep_moving', thread, do: 'nudge', text })) as Out);
      }
    });
    for (const out of outs) expect(out, JSON.stringify(out)).toMatchObject({ done: 'nudge' });
    expect(await asksCount()).toBe(before);
    expect(new Set(outs.map((o) => o.case)).size).toBe(1);
    const [log] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM case_messages WHERE case_id = ${String(outs[0]?.case)}::uuid AND body LIKE '%Keep this work moving: Say what blocks%'`,
    );
    expect(log?.n).toBe(1);
    // the case the count holds is named in `owes.waits`, not left a bare number
    let read: Out = {};
    await sessionDoes('Is it all named now?', async (_m, act) => {
      read = (await act({ action: 'system' })) as Out;
    });
    const owes = ((read.structuredContent ?? read) as { master: { owes: { waits: unknown[] } } })
      .master.owes;
    expect(JSON.stringify(owes.waits)).toContain('answer the case that waits on the driver');
  });
});

/** A dispatched job of a run the idle sweep marked stranded, so core's own rule reads the run stuck (or, with `stranded` false, working). */
const runningJob = async (opts: { stranded: boolean; type?: string }): Promise<string> => {
  const issue = await createTestIssue(w.projectId, w.ownerId, nextSeq++, {
    status: 'in_progress',
    createdAt: new Date(),
  });
  const runId = randomUUID();
  const jobId = randomUUID();
  const sessionId = randomUUID();
  const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
  if (opts.stranded) {
    await db.execute(sql`
      UPDATE issues SET session_context = ${JSON.stringify({ strand: { at: hourAgo, status: 'in_progress', reason: 'no_live_session' } })}::jsonb
      WHERE id = ${issue.id}`);
  }
  await withKernelMarker(db, async (tx) => {
    await tx.execute(sql`
      INSERT INTO pipeline_runs (id, project_id, issue_id, kind, status, started_at)
      VALUES (${runId}, ${w.projectId}, ${issue.id}, 'issue', 'running', ${hourAgo})`);
    await tx.execute(sql`
      INSERT INTO agent_sessions (id, project_id, pipeline_run_id, kind, status, started_at, created_at)
      VALUES (${sessionId}, ${w.projectId}, ${runId}, 'pipeline', 'running', ${hourAgo}, ${hourAgo})`);
    await tx.execute(sql`
      INSERT INTO jobs (id, project_id, issue_id, pipeline_run_id, agent_session_id, created_by, type, status, payload, queued_at, dispatched_at, acked_at)
      VALUES (${jobId}, ${w.projectId}, ${issue.id}, ${runId}, ${sessionId}, ${w.ownerId}, ${opts.type ?? 'code'}, 'dispatched', '{}'::jsonb,
              ${hourAgo}, ${hourAgo}, ${hourAgo})`);
  });
  return jobId;
};

describe('ISS-1517: work that stands still is handed to the agent by a timed wake, no one asking', () => {
  it('hands the stall once as a task no member wrote, and none while nothing stands or once it was handed', async () => {
    await withKernelMarker(db, (tx) =>
      tx.execute(sql`UPDATE jobs SET status = 'cancelled' WHERE status IN ('held', 'dispatched')`),
    );
    await w.settleWarm();
    const heard: { from: unknown; text: string }[] = [];
    w.box.model = async (turn) => {
      for (const m of turn.messages) heard.push({ from: m.from, text: m.text });
    };
    const room = (await roomsHoldingSessions(w.projectId))[0];
    if (!room) throw new Error('the room holds no session');
    expect(await wakeOnStalls()).toBe(0);
    expect(await handStalls(room)).toBe(false);

    await heldJob(45 * 60_000);
    expect(await wakeOnStalls()).toBe(1);
    await expect
      .poll(() => heard.some((m) => m.text.includes('no one asked')), { timeout: 20_000 })
      .toBe(true);
    const note = heard.find((m) => m.text.includes('no one asked'));
    expect(note?.from).toBe('forge');
    expect(note?.text).toContain('Act first');
    expect(note?.text).toContain('support.keep_moving { do: redispatch, job, message }');
    expect(note?.text).toContain('support.ask_owner');
    expect(note?.text).toContain('never name a master');
    // the same stall in the same round is handed once, by either door
    expect(await handStalls(room)).toBe(false);
    expect(await wakeOnStalls()).toBe(0);
  });
});

describe('ISS-1517: a stalled running run can be restarted, refused by name where unsafe', () => {
  it('restarts a dispatched job whose run reads stuck: the box is asked to stop it and the next attempt is queued', async () => {
    const job = await runningJob({ stranded: true });
    const out: Record<string, Out> = {};
    await sessionDoes('Restart the stuck build', async ({ thread, message }, act) => {
      out.restart = (await act({
        action: 'keep_moving',
        thread,
        do: 'redispatch',
        job,
        message,
      })) as Out;
    });
    expect(out.restart, JSON.stringify(out.restart)).toMatchObject({
      done: 'redispatch',
      job,
      restarted: true,
    });
    const [old] = await rows<{ status: string }>(
      sql`SELECT status FROM jobs WHERE id = ${job}::uuid`,
    );
    expect(old?.status).toBe('failed');
    const next = await rows<{ status: string }>(
      sql`SELECT status FROM jobs WHERE retry_of = ${job}::uuid`,
    );
    expect(next.map((r) => r.status)).toEqual(['queued']);
  });

  it('refuses a run that reads working, a release job and a job already over, by name, and leaves each as it was', async () => {
    const working = await runningJob({ stranded: false });
    const release = await runningJob({ stranded: true, type: 'release_batch' });
    const outs: Record<string, Out> = {};
    await sessionDoes('Restart the other builds too', async ({ thread, message }, act) => {
      const base = { action: 'keep_moving', thread, do: 'redispatch', message };
      outs.working = (await act({ ...base, job: working })) as Out;
      outs.release = (await act({ ...base, job: release })) as Out;
      // the exact call the release refusal advises (ISS-1579 judge k919a: it advised a removed door)
      outs.advised = (await act({
        action: 'case_say',
        thread,
        title: 'Release run stands still',
        body: 'The release run stands still and is never sent again from chat; shall it be cancelled?',
        waitOn: { role: 'owner' },
        options: [{ label: 'Cancel it' }, { label: 'Leave it' }],
        recommendation: 'Cancel it',
      })) as Out;
    });
    expect(JSON.stringify(outs.release)).toContain(
      'support.case_say { title, body, waitOn: { role: owner }, options, recommendation }',
    );
    expect(JSON.stringify(outs.release)).not.toContain('raise_owed');
    expect((outs.advised as Out).isError, JSON.stringify(outs.advised)).toBe(false);
    expect(refusalCodes(outs.working as Out)).toContain('SUPPORT_MOVE_RUN_NOT_STUCK');
    expect(refusalCodes(outs.release as Out)).toContain('SUPPORT_MOVE_RUN_IS_RELEASE');
    const left = await rows<{ status: string }>(
      sql`SELECT status FROM jobs WHERE id IN (${working}::uuid, ${release}::uuid)`,
    );
    expect(left.map((r) => r.status)).toEqual(['dispatched', 'dispatched']);
  });
});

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
async function systemRun(agoMinutes: number, beatMinutesAgo: number | null = null): Promise<string> {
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

    const runsBefore = (await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM pipeline_runs`))[0]?.n;
    let out: Out = {};
    await sessionDoes('Place a master for the order sync', async ({ thread }, act) => {
      out = (await act({ action: 'keep_moving', thread, do: 'replace_master' })) as Out;
    });
    expect(refusalCodes(out), JSON.stringify(out)).toContain('SUPPORT_MOVE_STOOD_DOWN');
    expect(JSON.stringify(out)).toMatch(
      /stood down by chuongld at \d{4}-\d\d-\d\dT[\d:.]+Z: four writes to the release path are outstanding; stand-up is the way back/,
    );
    expect(
      (await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM pipeline_runs`))[0]?.n,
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
      (await rows<{ status: string }>(sql`SELECT status FROM pipeline_runs WHERE id = ${id}::uuid`))[0]
        ?.status;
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
      return (out.structuredContent ?? out) as { master: { liveness: string; standDown: Out | null } };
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
