/**
 * ISS-1639 (REQ-122 criteria 1-3, 5-7): a master that failed without a word is detected and its
 * owner told once; after a re-login only the masters whose login failed are woken; what each pass
 * cost is recorded, a costly pass that did nothing is flagged and the owner gets one line a day.
 *
 * Planted: a master core holds live whose pane the box reads absent (a dead pane); a pane alive whose
 * conversation holds the tool error that says its `forge` server is not connected; a box whose
 * account refused with `auth`, holding a master on one project, with a second master placed on it
 * after the refusal; passes closed with tokens, one that moved nothing and one that dispatched.
 *
 * @direct-test-of packages/core/src/masters/health.ts
 * @direct-test-of packages/core/src/devices/master-failures.ts
 * @direct-test-of packages/core/src/devices/master-limit.ts
 * @direct-test-of packages/core/src/masters/token-meter.ts
 * @direct-test-of packages/core/src/master-health-sweep.ts
 * @direct-test-of packages/core/src/master-token-days.ts
 * @direct-test-of packages/core/src/gate-stall-week.ts
 */

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { db } from '../../src/db/client.js';
import { withKernelMarker } from '../../src/db/kernel-marker.js';
import {
  openMasterFailure,
  tellMasterFailure,
  tellStandingMasterFailures,
} from '../../src/devices/index.js';
import { gateStallWeekLine, tellGateStallWeeks, weekEndOf } from '../../src/gate-stall-week.js';
import { tellTokenDays } from '../../src/master-token-days.js';
import { untoldTokenDays } from '../../src/masters/token-meter.js';
import { api, userToken } from '../helpers/api.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { ok, seedLandedWorld, world } from '../helpers/landed-world.js';

type Doc = Record<string, unknown>;

interface Box {
  deviceId: string;
  token: string;
  runnerId: string;
}

/** A device bound to the world's project, its token reaching every project in `also` too. */
async function box(also: string[] = []): Promise<Box> {
  const deviceId = await createTestDevice(world.ownerId);
  const runnerId = await bindTestRunner(world.projectId, deviceId);
  for (const p of also) await bindTestRunner(p, deviceId);
  const token = (
    await mintPat({
      permissions: ['*'],
      userId: world.ownerId,
      name: `box-${deviceId.slice(0, 8)}`,
      deviceId,
      projectIds: [world.projectId, ...also],
    })
  ).plaintext;
  return { deviceId, token, runnerId };
}

const declare = async (b: Box, projectId: string): Promise<string> =>
  (
    await ok(
      api(b.token, 'POST', '/api/devices/me/master-session', {
        projectId,
        name: `forge-master-${projectId.slice(0, 4)}`,
        maxJobPanes: 1,
      }),
    )
  ).sessionId as string;

/** The facts of a master serving its project: a pane up and nothing wrong, `over` where a test plants. */
const facts = (over: Doc = {}): Doc => ({
  restarting: null,
  terminal: true,
  standing: 'proceed',
  pane: 'alive',
  capability: 'current',
  serversReadable: true,
  work: { poolWaits: false, jobPanes: 0 },
  conversation: { id: 'conv-1639', transcript: 'present', elsewhere: 'none' },
  placement: { placed: { plugins: 'aaaa' }, unreadable: null, now: { plugins: 'aaaa' } },
  holding: { kind: 'nothing' },
  turn: { kind: 'ended' },
  idle: {
    noWorkForSeconds: 0,
    pane: null,
    children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
  },
  limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
  nudge: { last: null, since: 'unreported' },
  ...over,
});

const verdict = (b: Box, over: Doc = {}, projectId = world.projectId, runnerId = b.runnerId) =>
  ok(
    api(b.token, 'POST', '/api/devices/me/master-session/verdict', {
      projectId,
      runnerId,
      facts: facts(over),
    }),
  );

const failures = (projectId: string) =>
  rows<{
    kind: string;
    told_at: string | null;
    cleared_at: string | null;
    woken_at: string | null;
  }>(
    sql`SELECT kind, told_at, cleared_at, woken_at FROM master_failures
         WHERE project_id = ${projectId}::uuid ORDER BY detected_at, kind`,
  );

/** The notices the owner holds for failed masters of the project, open ones only. */
const openNotices = async (projectId: string) =>
  (
    await rows<{ title: string }>(
      sql`SELECT title FROM notifications
           WHERE project_id = ${projectId}::uuid AND type = 'pipeline_wedge'
             AND resolution_key LIKE 'wedge:master-failure:%' AND resolved_at IS NULL
           ORDER BY created_at`,
    )
  ).map((r) => r.title);

const MINUTES = (n: number) => new Date(Date.now() + n * 60_000);

describe('ISS-1639: a master whose pane is gone is detected and its owner told once per failure', () => {
  it('opens one failure at first sight, tells once after the grace, and a pane that returns clears it', async () => {
    await seedLandedWorld();
    const b = await box();
    await declare(b, world.projectId);

    // the box reads no pane, and core holds the master live: one failure, not yet told (a placement
    // is absent for a few minutes), and a second verdict opens no second
    await verdict(b, { pane: 'absent', capability: null, serversReadable: null, placement: null });
    await verdict(b, { pane: 'absent', capability: null, serversReadable: null, placement: null });
    expect((await failures(world.projectId)).map((f) => [f.kind, f.told_at])).toEqual([
      ['pane_dead', null],
    ]);
    expect(await tellStandingMasterFailures(new Date())).toBe(0);
    expect(await openNotices(world.projectId)).toEqual([]);

    // stood past the grace: told once, however often the sweep and the verdict read it again
    expect(await tellStandingMasterFailures(MINUTES(4))).toBe(1);
    expect(await tellStandingMasterFailures(MINUTES(5))).toBe(0);
    await verdict(b, { pane: 'absent', capability: null, serversReadable: null, placement: null });
    expect(await tellStandingMasterFailures(MINUTES(6))).toBe(0);
    expect(await openNotices(world.projectId)).toHaveLength(1);
    expect((await openNotices(world.projectId))[0]).toContain('is gone');

    // the pane is back: the failure ends and its notice reads resolved
    await verdict(b);
    const [ended] = await failures(world.projectId);
    expect(ended?.cleared_at).not.toBeNull();
    expect(await openNotices(world.projectId)).toEqual([]);

    // a second absence is a second failure, told again
    await verdict(b, { pane: 'absent', capability: null, serversReadable: null, placement: null });
    expect(await tellStandingMasterFailures(MINUTES(10))).toBe(1);
    expect(await failures(world.projectId)).toHaveLength(2);
  });

  it('reads no failure where a restart, a stand-down or no master explains the absent pane', async () => {
    await seedLandedWorld();
    const b = await box();
    const gone = { pane: 'absent', capability: null, serversReadable: null, placement: null };
    // no master is held: an absent pane is a project with none, which is not this failure
    await verdict(b, gone);
    await declare(b, world.projectId);
    await verdict(b, { ...gone, restarting: 'the daemon is restarting' });
    await verdict(b, {
      ...gone,
      standing: 'stood_down',
      standDown: { by: 'o', why: null, agoSeconds: 5 },
    });
    expect(await failures(world.projectId)).toEqual([]);
  });
});

describe('ISS-1639: two sweeps racing on one failure tell the owner once', () => {
  it('claims told_at before telling, so a second sweep holding the same stale row tells nobody', async () => {
    await seedLandedWorld();
    const b = await box();
    await declare(b, world.projectId);
    const row = await openMasterFailure({
      projectId: world.projectId,
      deviceId: b.deviceId,
      sessionId: null,
      kind: 'mcp_disconnected',
      detail: 'MCP server "forge" is not connected',
    });
    // both sweeps read the row before either told: the same unclaimed row in two hands
    const told = await Promise.all([tellMasterFailure(row), tellMasterFailure(row)]);
    expect(told.filter(Boolean)).toHaveLength(1);
    expect(await openNotices(world.projectId)).toHaveLength(1);
  });
});

describe('ISS-1689: a master whose forge server dropped is restarted once and its owner told once', () => {
  it('replaces the pane at the first loss without telling, and tells once when the replacement lost it too', async () => {
    await seedLandedWorld();
    const b = await box();
    await declare(b, world.projectId);
    const lost = { mcpLost: { detail: 'MCP server "forge" is not connected', agoMs: 4000 } };

    const first = await verdict(b, lost);
    expect(first.verdict).toMatchObject({ act: 'replace', reason: 'mcp_disconnected' });
    const [row] = await failures(world.projectId);
    expect(row?.kind).toBe('mcp_disconnected');
    expect(row?.told_at).toBeNull();
    expect(await openNotices(world.projectId)).toEqual([]);

    // the replacement is another session: the row names the one that was ended
    const [ended] = await rows<{ id: string }>(
      sql`INSERT INTO agent_sessions (kind, status, project_id, device_id, pipeline_run_id)
          SELECT 'chat', 'completed', project_id, device_id, pipeline_run_id FROM agent_sessions
           WHERE project_id = ${world.projectId}::uuid AND kind = 'master' LIMIT 1 RETURNING id`,
    );
    await db.execute(
      sql`UPDATE master_failures SET session_id = ${ended?.id}::uuid WHERE project_id = ${world.projectId}::uuid`,
    );
    const second = await verdict(b, lost);
    expect(second.verdict).toMatchObject({ act: 'leave', reason: 'mcp_disconnected' });
    await verdict(b, lost);
    expect(await failures(world.projectId)).toHaveLength(1);
    expect((await failures(world.projectId))[0]?.told_at).not.toBeNull();
    expect(await openNotices(world.projectId)).toEqual([
      expect.stringContaining('lost its Forge connection'),
    ]);

    // a pane that carries a connected server clears it
    await verdict(b);
    expect((await failures(world.projectId))[0]?.cleared_at).not.toBeNull();
    expect(await openNotices(world.projectId)).toEqual([]);
  });
});

describe('ISS-1639: after a re-login only the masters whose login failed are woken', () => {
  it('opens a login failure for each master held at the refusal, and wakes those and no other once the login is back', async () => {
    await seedLandedWorld();
    const other = (await createTestProject(world.ownerId)).id;
    const b = await box([other]);
    await declare(b, world.projectId);

    await ok(
      api(b.token, 'POST', '/api/devices/me/limit', {
        reason: 'auth',
        detail: 'Login expired · Please run /login',
      }),
    );
    expect((await failures(world.projectId)).map((f) => f.kind)).toEqual(['login_expired']);
    // the runner's own auth alarm already told the owner: the row is born told, and none is added
    expect((await failures(world.projectId))[0]?.told_at).not.toBeNull();
    expect(await openNotices(world.projectId)).toEqual([]);

    // a master placed after the refusal never failed on it
    await declare(b, other);
    expect(await failures(other)).toEqual([]);

    // another box failed on its own login too: its master is not this box's to wake
    const third = (await createTestProject(world.ownerId)).id;
    const b2 = await box([third]);
    await declare(b2, third);
    await ok(
      api(b2.token, 'POST', '/api/devices/me/limit', {
        reason: 'auth',
        detail: 'Login expired · Please run /login',
      }),
    );

    await ok(api(b.token, 'DELETE', '/api/devices/me/limit'));
    const [woken] = await failures(world.projectId);
    expect(woken?.woken_at).not.toBeNull();
    expect(woken?.cleared_at).not.toBeNull();
    expect(await failures(other)).toEqual([]);
    expect((await failures(third)).map((f) => [f.kind, f.woken_at, f.cleared_at])).toEqual([
      ['login_expired', null, null],
    ]);

    // a second clear wakes nobody: the failure was woken once
    await ok(api(b.token, 'DELETE', '/api/devices/me/limit'));
    expect(await failures(world.projectId)).toHaveLength(1);
    await ok(api(b2.token, 'DELETE', '/api/devices/me/limit'));
    expect((await failures(third))[0]?.woken_at).not.toBeNull();
  });
});

const settle = (b: Box, sessionId: string, passId: string, over: Doc) =>
  ok(
    api(b.token, 'POST', '/api/devices/me/master-session/pass', {
      op: 'settle',
      sessionId,
      passId,
      facts: {
        openedBy: 'this_daemon',
        served: true,
        openedAgoMs: 5_000,
        hooks: { turnsSinceOpen: 1, turnBeganAgoMs: 4_000, doing: 'idle', lastEventAgoMs: 1_000 },
        writtenAgoMs: null,
        dispatched: [],
        record: { worked: true, refusal: null },
        ...over,
      },
    }),
  );
const aPass = async (b: Box, sessionId: string, over: Doc): Promise<string> => {
  const opened = (await ok(
    api(b.token, 'POST', '/api/devices/me/master-session/pass', {
      op: 'open',
      sessionId,
      verb: 'dispatch',
    }),
  )) as { pass: { id: string } };
  await settle(b, sessionId, opened.pass.id, over);
  return opened.pass.id;
};
const BIG = { input: 100_000, output: 50_000, cacheRead: 3_000_000, cacheCreation: 200_000 };

describe('ISS-1639: tokens are recorded per pass, project and day; a costly pass that did nothing is flagged', () => {
  it('flags the costly pass that moved nothing, not one that dispatched or moved an issue, and says each finished day once', async () => {
    await seedLandedWorld();
    const b = await box();
    const sessionId = await declare(b, world.projectId);

    const idle = await aPass(b, sessionId, {
      record: { worked: true, refusal: null, tokens: { ...BIG, firstCall: 90_000 } },
    });
    const dispatched = await aPass(b, sessionId, {
      dispatched: ['ISS-1'],
      record: { worked: true, refusal: null, tokens: BIG },
    });
    // a pass that moved an issue between its start and its end did something, whatever it dispatched
    const opened = (await ok(
      api(b.token, 'POST', '/api/devices/me/master-session/pass', {
        op: 'open',
        sessionId,
        verb: 'triage',
      }),
    )) as { pass: { id: string } };
    const issue = await createTestIssue(world.projectId, world.ownerId, 7, {
      status: 'open',
      createdAt: new Date(),
    });
    await withKernelMarker(db, (tx) =>
      tx.execute(sql`
        INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, actor_id, source)
        VALUES ('issue', ${issue.id}, 'open', 'in_progress', 'user', 'agent', ${world.ownerId}, 'test')`),
    );
    await settle(b, sessionId, opened.pass.id, {
      record: { worked: true, refusal: null, tokens: BIG },
    });
    // a cheap pass that did nothing is not costly; a box that sends no tokens leaves no cost
    const cheap = await aPass(b, sessionId, {
      record: {
        worked: true,
        refusal: null,
        tokens: { input: 10, output: 5, cacheRead: 0, cacheCreation: 0, firstCall: 20_000 },
      },
    });
    const uncounted = await aPass(b, sessionId, {});

    const cost = async (id: string) =>
      (
        await rows<{
          weighed: string;
          did_nothing: boolean;
          costly: boolean;
          first_call: string | null;
        }>(
          sql`SELECT weighed, did_nothing, costly, first_call FROM master_pass_costs WHERE pass_id = ${id}::uuid`,
        )
      )[0];
    expect(await cost(idle)).toMatchObject({
      weighed: '650000',
      did_nothing: true,
      costly: true,
      first_call: '90000',
    });
    // a box older than the field leaves the first call unknown, never zero
    expect((await cost(dispatched))?.first_call).toBeNull();
    expect(await cost(dispatched)).toMatchObject({ did_nothing: false, costly: false });
    expect(await cost(opened.pass.id)).toMatchObject({ did_nothing: false, costly: false });
    expect(await cost(cheap)).toMatchObject({ did_nothing: true, costly: false });
    expect(await cost(uncounted)).toBeUndefined();

    // today is not told: the line comes once the day is over, once
    expect(await untoldTokenDays(new Date())).toEqual([]);
    const tomorrow = new Date(Date.now() + 24 * 60 * 60_000);
    const days = await untoldTokenDays(tomorrow);
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ projectId: world.projectId, passes: 4, wasted: 1, heavy: 1 });
    expect(await tellTokenDays(tomorrow)).toBe(1);
    expect(await tellTokenDays(tomorrow)).toBe(0);
    const lines = await rows<{ title: string; body: string }>(
      sql`SELECT title, body FROM notifications
           WHERE project_id = ${world.projectId}::uuid AND type = 'ops_alert'
             AND dedupe_key LIKE 'master-tokens:%'`,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]?.body).toContain('1 costly pass moved no issue and wrote no decision');
    expect(lines[0]?.body).toContain('1 opened over 40k tokens before any work');
  });
});

describe('ISS-2094: the master token meter and the weekly gate-stall report', () => {
  it("ISS-2094 c11: serves one day of a project's passes and first-call tokens, names a day with none, and holds a stranger to the read gate", async () => {
    await seedLandedWorld();
    const b = await box();
    const sessionId = await declare(b, world.projectId);
    await aPass(b, sessionId, {
      record: { worked: true, refusal: null, tokens: { ...BIG, firstCall: 90_000 } },
    });
    await aPass(b, sessionId, {
      record: { worked: true, refusal: null, tokens: { ...BIG, firstCall: 30_000 } },
    });
    await aPass(b, sessionId, { record: { worked: true, refusal: null, tokens: BIG } });
    const today = new Date().toISOString().slice(0, 10);
    const meter = `/api/projects/${world.projectId}/masters/token-meter`;
    const owner = await userToken(world.ownerId);
    const read = await ok(api(owner, 'GET', `${meter}?day=${today}`));
    expect(read).toMatchObject({
      day: today,
      passes: 3,
      says: null,
      tokens: 1_950_000,
      firstCall: { counted: 2, total: 120_000, max: 90_000, heavy: 1 },
    });
    expect(await ok(api(b.token, 'GET', meter))).toMatchObject({ day: today, passes: 3 });
    expect(await ok(api(owner, 'GET', `${meter}?day=2020-01-01`))).toMatchObject({
      passes: 0,
      says: 'no passes on 2020-01-01',
      firstCall: { counted: 0, total: 0, max: null },
    });
    expect((await api(owner, 'GET', `${meter}?day=yesterday`)).status).toBe(400);
    const outsider = (await createTestUser({ verified: true })).id;
    const stranger = await api(await userToken(outsider), 'GET', meter);
    const sibling = await api(
      await userToken(outsider),
      'GET',
      `/api/projects/${world.projectId}/masters/passes`,
    );
    expect(stranger.status, JSON.stringify(stranger.body)).toBe(sibling.status);
    expect(stranger.status).toBeGreaterThanOrEqual(403);
    expect(JSON.stringify(stranger.body)).not.toContain('passes":');
  });

  it('ISS-2094 c12: each finished week tells the owner of a worked project its gate stalls, a week with none as zero, once', async () => {
    await seedLandedWorld();
    const b = await box();
    const sessionId = await declare(b, world.projectId);
    await aPass(b, sessionId, { record: { worked: true, refusal: null, tokens: BIG } });
    const idleProject = (await createTestProject(world.ownerId)).id;
    const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60_000);
    const week = new Date(weekEndOf(nextWeek).getTime() - 7 * 24 * 60 * 60_000)
      .toISOString()
      .slice(0, 10);
    expect(await tellGateStallWeeks(new Date())).toBe(0);
    expect(await tellGateStallWeeks(nextWeek)).toBe(1);
    expect(await tellGateStallWeeks(nextWeek)).toBe(0);
    const told = await rows<{ project_id: string; title: string; body: string }>(
      sql`SELECT project_id, title, body FROM notifications
           WHERE dedupe_key LIKE 'gate-stalls:%' AND type = 'ops_alert'`,
    );
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({
      project_id: world.projectId,
      title: `Gate stalls, week of ${week}: 0 stalls, 0 h waiting`,
      body: 'Zero stalls: no agent waited on a gate this week.',
    });
    expect(told.some((t) => t.project_id === idleProject)).toBe(false);
    const line = gateStallWeekLine(
      [
        {
          gate: 'merge_check',
          stalls: 2,
          open: 1,
          refusals: 5,
          waitMs: 5_400_000,
          longestMs: 3_600_000,
        },
        {
          gate: 'release_criteria',
          stalls: 1,
          open: 0,
          refusals: 1,
          waitMs: 360_000,
          longestMs: 360_000,
        },
      ],
      week,
    );
    expect(line.title).toBe(`Gate stalls, week of ${week}: 3 stalls, 1.6 h waiting`);
    expect(line.body).toBe(
      'merge_check: 2 stalls, 1.5 h waiting, 1 still waiting\nrelease_criteria: 1 stall, 0.1 h waiting',
    );
  });
});
