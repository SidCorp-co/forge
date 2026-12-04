import { SEMANTIC_TEST_NAMES, type SemanticReadings } from '@forge/contracts/support-judge';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token is sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { supportReplyBarDays } from '../../src/db/schema-support-replay.js';
import { runDailyBars } from '../../src/support/reply-bars-daily.js';
import { semanticBreaches } from '../../src/support/semantic-findings.js';
import { JUDGE_SYSTEM, type JudgeModel } from '../../src/support/semantic-judge.js';
import {
  acceptCalibration,
  calibrate,
  judgeMayReopen,
  judgeWindow,
  readJudgeState,
  readVerdicts,
} from '../../src/support/semantic-judge-store.js';
import { api, patToken } from '../helpers/api.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';

// @direct-test-of packages/core/src/support/semantic-judge-store.ts
// @direct-test-of packages/core/src/support/judge-routes.ts
// @direct-test-of packages/core/src/support/reply-bars-daily.ts
//
// ISS-1534 / ISS-1540 (owner 2026-12-04, REQ-117): the semantic judge reads each reply against four
// tests, keeps a verdict and a reason per test, goes by the daily ladder as observe then warn, and
// reopens only once the owner has accepted a calibration measured on his own labels. Every reply is
// planted synthetic text; the model is a stub that fails the replies carrying the word PLANTED-BAD.

const w = new AgentWorld();
const T0 = new Date('2026-12-03T06:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const replyIds: string[] = [];
const ISSUE = '5d2f6a64-9f0e-4f4e-8a55-1c2b3d4e5f60';
/** The day's findings of the judge alone: the planted project also owes product debt, which is not under test. */
const judged = (o: { breaches: { rule: string; stage: string }[] }) =>
  o.breaches.filter((b) => b.rule.startsWith('semantic_'));
let rid = '';

const all = (verdict: 'pass' | 'fail', reason: string): SemanticReadings =>
  Object.fromEntries(SEMANTIC_TEST_NAMES.map((t) => [t, { verdict, reason }])) as SemanticReadings;

/** The stub judge: a reply carrying PLANTED-BAD fails the first test, every other reply passes all four. */
const stub: JudgeModel = async ({ user }) => ({
  ok: true,
  model: 'stub-judge',
  text: JSON.stringify(
    user.includes('PLANTED-BAD')
      ? { ...all('pass', 'ok'), answer_first: { verdict: 'fail', reason: 'opens on the how' } }
      : all('pass', 'ok'),
  ),
});

const base = (path: string) => `/api/projects/${w.projectId}/support/judge${path}`;

beforeAll(async () => {
  await w.openAgent();
  const room = (await w.rooms()).find((r) => r.rid === w.rid);
  rid = String(room?.rid);
  const roomId = String(room?.id);
  const put = async (thread: string, min: number, text: string, shots: string[] = []) => {
    await db.execute(sql`INSERT INTO support_actions
      (room_id, project_id, thread, kind, actor_kind, input, created_at)
      VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'reply', 'session',
        ${JSON.stringify({ text, shots })}::jsonb, ${at(min).toISOString()}::timestamptz)`);
  };
  await put('t1', 1, 'PLANTED-BAD: first how it was found, then at the end that it is done.');
  await put('t2', 2, 'Done: the flag is on again.');
  await put('t3', 3, 'Planted: the page now shows the new tab.', ['shot-1']);
  const got = await rows<{ id: string }>(
    sql`SELECT id FROM support_actions WHERE project_id = ${w.projectId}::uuid AND kind = 'reply' ORDER BY created_at`,
  );
  replyIds.push(...got.map((r) => r.id));
}, 120_000);

afterAll(() => w.stop());

describe('the judge keeps a reading per reply and names the room and the test', () => {
  it('reads each reply once, keeps verdict and reason per test, and reads none again', async () => {
    const first = await judgeWindow(w.projectId, at(0), at(60), stub);
    expect(first).toEqual({ judged: 3, unjudged: [] });
    expect(await judgeWindow(w.projectId, at(0), at(60), stub)).toEqual({
      judged: 0,
      unjudged: [],
    });
    const kept = await readVerdicts(w.projectId, at(0), at(60));
    expect(kept).toHaveLength(3);
    expect(kept.find((k) => k.replyId === replyIds[0])?.readings.answer_first).toEqual({
      verdict: 'fail',
      reason: 'opens on the how',
    });
    // the row holds readings and reasons, never the reply's words
    const raw = JSON.stringify(
      await rows(
        sql`SELECT * FROM support_semantic_verdicts WHERE project_id = ${w.projectId}::uuid`,
      ),
    );
    expect(raw).not.toContain('PLANTED-BAD');
    expect(raw).not.toContain('flag is on again');
  });

  it('planted red: the failed test is named by room and rule', async () => {
    const found = semanticBreaches(await readVerdicts(w.projectId, at(0), at(60)));
    expect(found).toEqual([
      {
        room: rid,
        rule: 'semantic_answer_first',
        detail: '1 of 3 judged replies failed answer_first: opens on the how',
      },
    ]);
  });

  it('a reply the model cannot read is said, never kept as a pass', async () => {
    await db.execute(sql`INSERT INTO support_actions
      (room_id, project_id, thread, kind, actor_kind, input, created_at)
      SELECT room_id, project_id, 't9', 'reply', 'session', '{"text":"Planted unread."}'::jsonb, ${at(9).toISOString()}::timestamptz
      FROM support_actions WHERE id = ${replyIds[0]}::uuid`);
    const run = await judgeWindow(w.projectId, at(0), at(60), async () => ({
      ok: false,
      why: 'unconfigured: no model',
    }));
    expect(run.judged).toBe(0);
    expect(run.unjudged).toHaveLength(1);
    expect(await readVerdicts(w.projectId, at(0), at(60))).toHaveLength(3);
  });
});

describe('uncalibrated, the judge observes then warns and never reopens; calibrated, it can', () => {
  const day = (d: number, extra: Partial<Parameters<typeof runDailyBars>[0]> = {}) => {
    const reopened: string[] = [];
    return runDailyBars({
      now: () => new Date(Date.UTC(2026, 11, d, 12)),
      projects: async () => [w.projectId],
      rooms: async () => [],
      cases: async () => ({ perCase: [], questions: 0, readable: 0, readableCases: [] }),
      records: async () => [],
      ideas: async () => [],
      handIdeas: async () => 0,
      judge: async (p) => ({
        breaches: semanticBreaches(await readVerdicts(p, at(0), at(60))),
        unjudged: 0,
      }),
      owners: async () => [ISSUE],
      reopen: async ({ issueId }) => {
        reopened.push(issueId);
        return 'reopened';
      },
      ...extra,
    }).then((outcome) => ({ outcome, reopened }));
  };

  it('day 1 observed, day 2 warned and no issue reopened, in the real day table', async () => {
    expect(await judgeMayReopen(w.projectId)).toBe(false);
    const one = await day(10);
    expect(judged(one.outcome).map((b) => [b.rule, b.stage])).toEqual([
      ['semantic_answer_first', 'observed'],
    ]);
    const two = await day(11);
    expect(judged(two.outcome).map((b) => b.stage)).toEqual(['warned']);
    expect(two.reopened).toEqual([]);
    const stored = (
      await db
        .select({ rule: supportReplyBarDays.rule, stage: supportReplyBarDays.stage })
        .from(supportReplyBarDays)
        .where(eq(supportReplyBarDays.projectId, w.projectId))
    ).filter((r) => r.rule.startsWith('semantic_'));
    expect(stored.map((s) => s.stage).sort()).toEqual(['observed', 'warned']);
  });

  it('the door refuses what is not the owner’s or not measured, by name', async () => {
    // no label yet: a calibration has nothing to be measured against
    const none = await api(w.owner, 'POST', base('/calibrations'), {});
    expect(none.status).toBe(409);
    expect(JSON.stringify(none.body)).toContain('SUPPORT_JUDGE_NO_LABELS');
    // a reply that is not the project's
    const stray = await api(w.owner, 'POST', base('/labels'), {
      reply: '00000000-0000-4000-8000-000000000000',
      test: 'answer_first',
      verdict: 'fail',
    });
    expect(stray.status).toBe(404);
    expect(JSON.stringify(stray.body)).toContain('SUPPORT_JUDGE_REPLY_UNKNOWN');
    // an agent's credential labels nothing and accepts nothing
    const agent = await createTestUser({ kind: 'agent' });
    await addProjectMember(w.projectId, agent.id, 'admin');
    const token = await patToken(agent.id, [w.projectId]);
    const refused = await api(token, 'POST', base('/labels'), {
      reply: replyIds[0],
      test: 'answer_first',
      verdict: 'fail',
    });
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).toContain('SUPPORT_JUDGE_PERSON_ONLY');
    expect((await readJudgeState(w.projectId)).labels.answer_first).toBe(0);
  });

  it('measures agreement on the owner’s labels, and only an accepted latest run lets the judge reopen', async () => {
    // the owner labels the three replies for each test; he agrees with the judge on all but one
    const owner = (reply: string, test: string, verdict: string) =>
      api(w.owner, 'POST', base('/labels'), { reply, test, verdict });
    for (const [i, id] of replyIds.entries()) {
      for (const t of SEMANTIC_TEST_NAMES) {
        const judged = i === 0 && t === 'answer_first' ? 'fail' : 'pass';
        // the planted disagreement: the owner passes the first reply on only_what_needed, the judge too
        const verdict = i === 2 && t === 'plain_language' ? 'fail' : judged;
        const put = await owner(id as string, t, verdict);
        expect(put.status, JSON.stringify(put.body)).toBe(201);
      }
    }
    const run = await calibrate(w.projectId, stub);
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.calibration.agreement.answer_first).toEqual({ n: 3, agree: 3, rate: 1 });
    expect(run.calibration.agreement.plain_language.rate).toBeCloseTo(2 / 3);
    // the whole reply: the owner fails replies 1 and 3, the judge only reply 1: two of three agree
    expect(run.calibration.whole).toEqual({ n: 3, agree: 2, rate: 2 / 3 });
    expect(run.calibration.acceptedAt).toBeNull();
    // measured but not accepted: it still only warns
    expect(await judgeMayReopen(w.projectId)).toBe(false);
    const state = await readJudgeState(w.projectId);
    expect(state.mode).toBe('observe_warn');
    expect(state.labels.answer_first).toBe(3);

    const accepted = await api(
      w.owner,
      'POST',
      base(`/calibrations/${run.calibration.id}/accept`),
      { note: 'enough for a first month' },
    );
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(await judgeMayReopen(w.projectId)).toBe(true);
    const again = await api(
      w.owner,
      'POST',
      base(`/calibrations/${run.calibration.id}/accept`),
      {},
    );
    expect(JSON.stringify(again.body)).toContain('SUPPORT_JUDGE_CALIBRATION_ACCEPTED');

    // calibrated: the judge's repeat now sends the owning issue back
    const three = await day(12);
    expect(judged(three.outcome).map((b) => [b.rule, b.stage])).toEqual([
      ['semantic_answer_first', 'reopened'],
    ]);
    expect(three.reopened).toEqual([ISSUE]);

    // a newer run, on newer labels, takes the acceptance away until the owner accepts it
    const newer = await calibrate(w.projectId, stub);
    expect(newer.ok).toBe(true);
    expect(await judgeMayReopen(w.projectId)).toBe(false);
    const stale = await acceptCalibration({
      projectId: w.projectId,
      calibrationId: run.calibration.id,
      by: 'owner',
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.refusal.code).toBe('SUPPORT_JUDGE_CALIBRATION_STALE');
  });

  it('a run that measured a test over no labelled reply cannot be accepted', async () => {
    const fresh = await createTestUserProjectWithLabelOnly();
    expect(fresh.refusal).toBe('SUPPORT_JUDGE_CALIBRATION_UNMEASURED');
  });
});

describe('a verdict is kept per judge text (ISS-1566)', () => {
  const newer = `${JUDGE_SYSTEM}\nPlanted newer sentence.`;
  const strict: JudgeModel = async () => ({
    ok: true,
    model: 'stub-judge-2',
    text: JSON.stringify(all('fail', 'newer text')),
  });
  const countOf = async (id: string) =>
    (
      await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM support_semantic_verdicts WHERE reply_action_id = ${id}::uuid`,
      )
    )[0]?.n;

  it('planted re-judge: a new text reads the reply again, keeps the old verdict, and each text reads its own', async () => {
    const run = await judgeWindow(w.projectId, at(0), at(60), strict, 40, newer);
    expect(run.judged).toBe(4);
    expect(await countOf(replyIds[0] as string)).toBe(2);
    // the same new text reads nothing again
    expect((await judgeWindow(w.projectId, at(0), at(60), strict, 40, newer)).judged).toBe(0);
    const current = await readVerdicts(w.projectId, at(0), at(60), newer);
    expect(current).toHaveLength(4);
    expect(current.every((v) => v.readings.answer_first.verdict === 'fail')).toBe(true);
    // the served text still reads its own, untouched verdicts
    const old = await readVerdicts(w.projectId, at(0), at(60));
    expect(old).toHaveLength(3);
    expect(old.filter((v) => v.readings.answer_first.verdict === 'fail')).toHaveLength(1);
  });

  it('the calibration reads the verdicts of the current text', async () => {
    const run = await calibrate(w.projectId, strict, newer);
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    // the new text fails everything; the owner failed only the first reply's answer_first
    expect(run.calibration.agreement.answer_first).toEqual({ n: 3, agree: 1, rate: 1 / 3 });
    expect(run.calibration.whole).toEqual({ n: 3, agree: 2, rate: 2 / 3 });
    expect(run.calibration.textVersion).not.toBe('legacy');
    const state = await readJudgeState(w.projectId);
    expect(state.textVersion).not.toBe(run.calibration.textVersion);
  });
});

/** A calibration over one label for one test only: three tests unmeasured, so the acceptance is refused. */
async function createTestUserProjectWithLabelOnly(): Promise<{ refusal: string | null }> {
  const { createTestProject } = await import('../helpers/factories.js');
  const owner = await createTestUser({ verified: true });
  const project = await createTestProject(owner.id, { name: 'Judge only' });
  await addProjectMember(project.id, owner.id, 'owner');
  const room = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE project_id = ${w.projectId}::uuid LIMIT 1`,
  );
  // a reply of this other project in a user room is needed to label it: borrow the room's reply row
  const [row] = await rows<{ id: string }>(sql`INSERT INTO support_actions
    (room_id, project_id, thread, kind, actor_kind, input, created_at)
    VALUES (${room[0]?.id}::uuid, ${project.id}::uuid, 'tx', 'reply', 'session', '{"text":"Planted only."}'::jsonb, now())
    RETURNING id`);
  const { labelReply } = await import('../../src/support/semantic-judge-store.js');
  await labelReply({
    projectId: project.id,
    replyId: String(row?.id),
    test: 'answer_first',
    verdict: 'pass',
    by: 'owner',
  });
  const run = await calibrate(project.id, stub);
  if (!run.ok) return { refusal: run.refusal.code };
  const accepted = await acceptCalibration({
    projectId: project.id,
    calibrationId: run.calibration.id,
    by: 'owner',
  });
  return { refusal: accepted.ok ? null : accepted.refusal.code };
}
