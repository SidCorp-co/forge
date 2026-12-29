/**
 * A cleanup report (REQ-79 BC-9, BC-10) against real Postgres over HTTP: it names every open debt once,
 * and its result follows from the debts it leaves, green exactly when each is carried as a priced
 * amnesty. Planted from forge-dev, 2026-10-31: debt 3d01ab3d (Deploy dev, a token only a person can
 * set) was left with the same reason by four green reports and one red (fire cb6546d2), which held
 * the next change rated high (ISS-842).
 *
 * @direct-test-of packages/core/src/cleanup/rules.ts
 * @direct-test-of packages/core/src/cleanup/service.ts
 * @direct-test-of packages/core/src/cleanup/store.ts
 * @direct-test-of packages/core/src/cleanup/fire.ts
 * @direct-test-of packages/core/src/cleanup/routes.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanupFirePlan } from '../../src/cleanup/index.js';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { plantSource } from '../helpers/cleanup-source.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { releaseWorld, seedProductionDeployTrigger } from '../helpers/release-world.js';

// a cleanup report's base is read on the project's source host (ISS-912): planted, never a real one
vi.mock('../../src/integrations/source-host/index.js', async (original) =>
  (await import('../helpers/cleanup-source.js')).mockedSourceHost(
    await original<typeof import('../../src/integrations/source-host/index.js')>(),
  ),
);

let projectId: string;
let ownerId: string;
let token: string;
const fx = releaseWorld(() => ({ projectId, ownerId }));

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

const call = async (
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
  as = token,
) => {
  const res = await api(as, method, path, body);
  return { status: res.status, body: res.body as Doc };
};
const codes = (res: { body: Doc }): string[] =>
  (res.body.error?.refusals ?? []).map((r: Doc) => r.code);
const rate = (issue: string, rating: 'low' | 'medium' | 'high') =>
  call('POST', `/api/issues/${issue}/impact`, { type: 'data', rating, reason: `rated ${rating}` });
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
const PRICE = {
  trades: 'Deploy dev stays red',
  costs: 'forge-dev moves only by hand deploys',
  endsWhen: 'a person sets COOLIFY_DEV_DEPLOY_TOKEN',
};
const carry = (debt: string, as = token) =>
  call('POST', `/api/projects/${projectId}/debts/${debt}/carry`, PRICE, as);
const deployDebt = async () =>
  (
    await debts({
      items: [
        {
          kind: 'red',
          check: 'Deploy dev',
          where: '.github/workflows (Deploy dev)',
          detail: 'COOLIFY_DEV_DEPLOY_TOKEN is empty; no diff can set a secret',
          impact: { type: 'config', rating: 'medium', reason: 'forge-dev moves by hand deploys' },
        },
      ],
    })
  ).body.debts[0] as string;

describe('a cleanup report (BC-9)', () => {
  it('names every open debt, cleared with how or remaining with why, and clears those it cleared', async () => {
    const first = (await debts({ items: [red('low')] })).body.debts[0] as string;
    const second = (await debts({ items: [{ ...red('medium'), kind: 'simplify' }] })).body
      .debts[0] as string;

    const short = await reportCleanup({ cleared: [{ debt: first, how: 'trimmed the copy' }] });
    expect(codes(short)).toEqual(['CLEANUP_REPORT_INCOMPLETE']);
    expect(JSON.stringify(short.body)).toContain(second);

    expect((await carry(second)).status).toBe(200);
    const whole = await reportCleanup({
      cleared: [{ debt: first, how: 'trimmed the copy' }],
      remains: [{ debt: second, why: 'the module is mid-rewrite under ISS-9' }],
    });
    expect(whole.status, JSON.stringify(whole.body)).toBe(201);
    expect(whole.body.open).toBe(1);
    const read = await ledger();
    expect(read.body.open.map((d: Doc) => d.id)).toEqual([second]);
    expect(read.body.cleared[0]).toMatchObject({ id: first, cleared: { how: 'trimmed the copy' } });
    const listed = await call('GET', `/api/projects/${projectId}/cleanup-reports`);
    expect(listed.body.reports[0]).toMatchObject({
      result: 'green',
      remains: [{ debt: second, why: 'the module is mid-rewrite under ISS-9' }],
    });
  });

  // cleanup 21284cd0: the read answered the newest 200 open debts while the report check counts
  // every one, so a run that named all it read was refused for the oldest it never saw
  it('reads and briefs every open debt past 200, so a report naming all it read is whole', async () => {
    const recorded: string[] = [];
    for (let batch = 0; batch < 5; batch++) {
      const items = Array.from({ length: 41 }, (_, i) => ({
        ...red('low'),
        where: `scripts/debt-${batch}-${i}.mjs`,
      }));
      recorded.push(...((await debts({ items })).body.debts as string[]));
    }
    const open = (await ledger()).body.open.map((d: Doc) => d.id as string);
    expect(open).toHaveLength(205);
    expect(new Set(open)).toEqual(new Set(recorded));
    const plan = await cleanupFirePlan({ projectId, fireId: randomUUID() });
    if (plan.kind !== 'run') throw new Error(`no run: ${JSON.stringify(plan)}`);
    expect(plan.prompt).toContain(recorded[0]);
    const report = await reportCleanup({
      result: 'red',
      remains: open.map((debt: string) => ({ debt, why: 'not reached this window' })),
    });
    expect(report.status, JSON.stringify(report.body)).toBe(201);
  });

  // ISS-1057: the audit holds no change, so a report covers nothing, and one still sending `covers`
  // (a run on an older brief) is refused by name rather than read and dropped in silence
  it('refuses `covers` by name, recording nothing', async () => {
    const high = await fx.insertIssue('awaiting_release');
    await rate(high, 'high');
    const res = await reportCleanup({ covers: [high] });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('covers');
    const listed = await call('GET', `/api/projects/${projectId}/cleanup-reports`);
    expect(listed.body.reports).toEqual([]);
  });
});

describe('a debt no change can clear, carried as a priced amnesty (BC-10, ISS-842)', () => {
  it('reads the same on every report: green leaving it once carried, and green refused until then', async () => {
    const debt = await deployDebt();
    const remains = [{ debt, why: 'a person must set the token' }];
    const early = await reportCleanup({ remains });
    expect([early.status, codes(early)]).toEqual([422, ['CLEANUP_RESULT_DISAGREES']]);
    expect(JSON.stringify(early.body)).toContain(debt);
    expect((await reportCleanup({ result: 'red', remains })).status).toBe(201);

    expect((await carry(debt)).body).toEqual({ debt, carried: true });
    for (let fire = 0; fire < 3; fire += 1) {
      const green = await reportCleanup({ remains });
      expect([green.status, codes(green)], JSON.stringify(green.body)).toEqual([201, []]);
      const reddened = await reportCleanup({ result: 'red', remains });
      expect(codes(reddened)).toEqual(['CLEANUP_RESULT_DISAGREES']);
    }
    const [open] = (await ledger()).body.open as Doc[];
    expect(open?.carried).toMatchObject({ ...PRICE, by: ownerId });
  });

  it('stops being carried when its amnesty is withdrawn, and a cleared debt cannot be carried', async () => {
    const debt = await deployDebt();
    await carry(debt);
    const dropped = await call('DELETE', `/api/projects/${projectId}/debts/${debt}/carry`);
    expect(dropped.body).toEqual({ debt, carried: false });
    expect(codes(await reportCleanup({ remains: [{ debt, why: 'x' }] }))).toEqual([
      'CLEANUP_RESULT_DISAGREES',
    ]);
    expect((await reportCleanup({ cleared: [{ debt, how: 'the token was set' }] })).status).toBe(
      201,
    );
    expect(codes(await carry(debt))).toEqual(['CLEANUP_DEBT_UNKNOWN']);
    expect(codes(await carry(randomUUID()))).toEqual(['CLEANUP_DEBT_UNKNOWN']);
  });

  it('is priced by a project admin only, and needs all three of what it trades, costs and ends on', async () => {
    const debt = await deployDebt();
    const memberId = (await createTestUser({ verified: true })).id;
    await addProjectMember(projectId, memberId, 'member');
    const member = await carry(debt, await userToken(memberId));
    expect(member.status).toBe(403);
    const short = await call('POST', `/api/projects/${projectId}/debts/${debt}/carry`, {
      trades: 'x',
      costs: 'y',
    });
    expect(short.status).toBe(400);
    expect((await ledger()).body.open[0].carried).toBeNull();
  });

  it("is named in the run's brief with its price, and starts no run alone", async () => {
    const debt = await deployDebt();
    await carry(debt);
    const idle = await cleanupFirePlan({ projectId, fireId: randomUUID() });
    expect(idle.kind).toBe('nothing');
    // a carried debt alone starts no run; an open uncarried one does (ISS-1057: no change waits)
    await debts({ items: [red('low')] });
    const plan = await cleanupFirePlan({ projectId, fireId: randomUUID() });
    if (plan.kind !== 'run') throw new Error(`no run: ${JSON.stringify(plan)}`);
    expect(plan.prompt).toContain(debt);
    expect(plan.prompt).toMatch(
      new RegExp(
        `CARRIED, a priced amnesty by [^:]+: trades ${PRICE.trades}; costs ${PRICE.costs}; ends when ${PRICE.endsWhen}`,
      ),
    );
    expect(plan.prompt).toContain('The result is not yours to judge (REQ-79 BC-10)');
  });
  // dev, 2026-10-31: fire c7fad5c4 over only carried 3d01ab3d skipped, while ISS-834 (high) had landed
  // with no report since, so the next change rated high could never land
  it('starts a run while a change rated high landed with no report since on its base, and none once a green one follows there', async () => {
    await fx.declareProduction({ baseUrl: 'http://coolify.invalid', targets: [] });
    await seedProductionDeployTrigger(projectId, ownerId, 'on-land');
    const debt = await deployDebt();
    await carry(debt);
    const high = await fx.insertIssue('awaiting_release');
    await rate(high, 'high');
    await db.execute(sql`UPDATE issues SET merged_at = now() WHERE id = ${high}`);
    const plan = () => cleanupFirePlan({ projectId, fireId: randomUUID() });
    expect((await plan()).kind).toBe('run');
    const remains = [{ debt, why: 'a person must set the token' }];
    // a green report on another branch is no report on the base the change landed on
    expect((await reportCleanup({ remains })).status).toBe(201);
    expect((await plan()).kind).toBe('run');
    const green = await reportCleanup({ base: { branch: 'main', sha: 'c'.repeat(40) }, remains });
    expect([green.status, codes(green)]).toEqual([201, []]);
    expect((await plan()).kind).toBe('nothing');
  });
});

// ISS-839 (FB-432, forge-dev 2026-10-31): the amnesty on 3d01ab3d and the master's evidence on
// 15f71b1d could go only into project memory, which the cleanup run reads only if recall finds it.
describe('evidence kept on a debt, where the cleanup run reads it (ISS-839)', () => {
  const evidence = (debt: string, body: unknown, as = token) =>
    call('POST', `/api/projects/${projectId}/debts/${debt}/evidence`, body, as);
  const SEEN = 'Coolify answers 401 to the dev deploy hook: the token is empty, not wrong';

  it("is kept on the debt in its giver's name, and the brief prints it with who priced the amnesty", async () => {
    await db.execute(sql`UPDATE users SET display_name = 'Decision Holder' WHERE id = ${ownerId}`);
    const memberId = (await createTestUser({ verified: true })).id;
    await addProjectMember(projectId, memberId, 'member');
    await db.execute(sql`UPDATE users SET display_name = 'The Master' WHERE id = ${memberId}`);
    const debt = await deployDebt();
    expect((await carry(debt)).status).toBe(200);
    const kept = await evidence(debt, { evidence: SEEN }, await userToken(memberId));
    expect([kept.status, kept.body]).toEqual([201, { debt, evidence: true }]);

    const open = (await ledger()).body.open as Doc[];
    expect(open.find((d) => d.id === debt)?.evidence).toEqual([
      { evidence: SEEN, by: memberId, at: expect.any(String) },
    ]);

    // a carried debt alone starts no run; an open uncarried one does (ISS-1057: no change waits)
    await debts({ items: [red('low')] });
    const plan = await cleanupFirePlan({ projectId, fireId: randomUUID() });
    if (plan.kind !== 'run') throw new Error(`no run: ${JSON.stringify(plan)}`);
    expect(plan.prompt).toContain(
      `CARRIED, a priced amnesty by Decision Holder: trades ${PRICE.trades}; costs ${PRICE.costs}; ends when ${PRICE.endsWhen}`,
    );
    expect(plan.prompt).toMatch(
      new RegExp(`evidence from The Master, \\d{4}-\\d{2}-\\d{2}: ${SEEN}`),
    );
    expect(plan.prompt).toContain(
      'detail: COOLIFY_DEV_DEPLOY_TOKEN is empty; no diff can set a secret',
    );
    expect(plan.prompt).toContain(`/api/projects/${projectId}/debts/<debt>/evidence { evidence }`);
  });

  it('reads the same on every later brief, and a report leaving the carried debt stays green', async () => {
    const debt = await deployDebt();
    await carry(debt);
    await evidence(debt, { evidence: SEEN });
    // an open uncarried debt starts each run (ISS-1057: no change waits on a cleanup)
    const owed = async () => (await debts({ items: [red('low')] })).body.debts[0] as string;
    let low = await owed();
    const brief = async () => {
      const plan = await cleanupFirePlan({ projectId, fireId: randomUUID() });
      if (plan.kind !== 'run') throw new Error(`no run: ${JSON.stringify(plan)}`);
      return plan.prompt.split('\n').filter((l) => l.includes(SEEN) || l.startsWith('  CARRIED'));
    };
    const first = await brief();
    expect(first).toHaveLength(2);
    const remains = [{ debt, why: 'a person must set the token' }];
    const green = await reportCleanup({ remains, cleared: [{ debt: low, how: 'fixed' }] });
    expect([green.status, codes(green)]).toEqual([201, []]);
    low = await owed();
    expect(await brief()).toEqual(first);
  });

  it('is refused by name on a debt that is not open here, and with no evidence', async () => {
    const debt = await deployDebt();
    expect(codes(await evidence(randomUUID(), { evidence: SEEN }))).toEqual([
      'CLEANUP_DEBT_UNKNOWN',
    ]);
    const cleared = await reportCleanup({ cleared: [{ debt, how: 'set the token' }] });
    expect(cleared.status).toBe(201);
    expect(codes(await evidence(debt, { evidence: SEEN }))).toEqual(['CLEANUP_DEBT_UNKNOWN']);
    const other = await deployDebt();
    expect((await evidence(other, { evidence: '' })).status).toBe(400);
    expect(codes(await evidence(other, {}))).toEqual(['CLEANUP_REFUSED']);
    expect((await evidence(other, { evidence: SEEN, by: 'someone' })).status).toBe(400);
    expect((await ledger()).body.open.find((d: Doc) => d.id === other)?.evidence).toEqual([]);
  });

  it('is refused to a reader who may not write on the project', async () => {
    const debt = await deployDebt();
    const outsider = await userToken((await createTestUser({ verified: true })).id);
    const res = await evidence(debt, { evidence: SEEN }, outsider);
    expect(res.status).toBe(403);
  });
});

describe('a repeat of an open debt, carried onto it by the call its warning names (ISS-2345)', () => {
  it('ISS-2345 (FB-1731): warns a repeat first with the call that carries it, and following it leaves one open debt', async () => {
    const worktrees = (where: string) => ({
      kind: 'debt',
      where,
      detail: `leftover worktrees: ${where}`,
      impact: { type: 'runner', rating: 'low', reason: 'disk on the box' },
    });
    const first = await debts({
      items: [worktrees('/home/dev/forge/projects/orvio/.claude/worktrees: iss-101, iss-126')],
    });
    const [original] = first.body.debts as string[];
    expect(first.body.warnings).toEqual([]);

    const res = await api(token, 'POST', `/api/projects/${projectId}/debts`, {
      items: [worktrees('.claude/worktrees/{iss-101,iss-126}'), red('high')],
    });
    expect(res.status).toBe(201);
    const body = res.body as Doc;
    const [repeat] = body.debts as string[];
    const head = JSON.stringify(body).slice(0, 400);
    expect(head).toContain(`"warnings":[{"code":"DEBT_WHERE_OVERLAPS"`);
    expect(head).toContain(`Debt ${repeat} repeats open debt ${original}`);
    expect(Object.keys(body).slice(0, 2)).toEqual(['debts', 'warnings']);
    expect(body.warnings.map((w: Doc) => w.code)).toEqual([
      'DEBT_WHERE_OVERLAPS',
      'RED_RATED_HIGH',
    ]);
    const named = `POST /api/projects/${projectId}/debts/${original}/evidence {"repeat":"${repeat}"}`;
    expect(body.warnings[0].detail).toContain(named);
    expect((await ledger()).body.open).toHaveLength(3);

    const [, method, path, json] = named.match(/^(POST) (\S+) (.+)$/) ?? [];
    const followed = await api(token, method as 'POST', path ?? '', JSON.parse(json ?? '{}'));
    expect([followed.status, followed.body]).toEqual([
      200,
      { debt: original, evidence: true, carried: repeat },
    ]);
    const read = (await ledger()).body;
    const worktreeDebts = (read.open as Doc[]).filter((d) => d.kind === 'debt');
    expect(worktreeDebts.map((d) => d.id)).toEqual([original]);
    expect(worktreeDebts[0]?.evidence).toEqual([
      {
        evidence: expect.stringMatching(
          new RegExp(
            `^Repeat ${repeat}, filed \\d{4}-\\d{2}-\\d{2} \\[debt\\] at \\.claude/worktrees/\\{iss-101,iss-126\\}: leftover worktrees`,
          ),
        ),
        by: ownerId,
        at: expect.any(String),
      },
    ]);
    expect((read.cleared as Doc[]).find((d) => d.id === repeat)?.cleared).toEqual({
      reportId: null,
      how: `carried onto ${original} as a repeat`,
      at: expect.any(String),
    });
    const plan = await cleanupFirePlan({ projectId, fireId: 'fire-r' });
    const prompt = plan.kind === 'run' ? plan.prompt : '';
    expect(prompt).toContain(original);
    expect(prompt).not.toContain(`- ${repeat}`);

    const again = await api(token, 'POST', path ?? '', { repeat });
    expect([again.status, codes({ body: again.body as Doc })]).toEqual([
      422,
      ['CLEANUP_DEBT_UNKNOWN'],
    ]);
    const self = await api(token, 'POST', path ?? '', { repeat: original });
    expect(codes({ body: self.body as Doc })).toEqual(['CLEANUP_REFUSED']);
    const empty = await api(token, 'POST', path ?? '', {});
    expect([empty.status, codes({ body: empty.body as Doc })]).toEqual([422, ['CLEANUP_REFUSED']]);
  });

  it('ISS-2345: marks an uncarried repeat on the ledger and the brief, and plain evidence files no debt', async () => {
    const item = (where: string) => ({
      kind: 'debt',
      where,
      detail: 'leftover worktrees',
      impact: { type: 'runner', rating: 'low', reason: 'disk on the box' },
    });
    const [original] = (await debts({ items: [item('.claude/worktrees/')] })).body
      .debts as string[];
    const [repeat] = (await debts({ items: [item('.claude/worktrees (iss-101)')] })).body
      .debts as string[];
    const open = (await ledger()).body.open as Doc[];
    expect(open.map((d) => [d.id, d.repeatOf])).toEqual([
      [repeat, original],
      [original, null],
    ]);
    const plan = await cleanupFirePlan({ projectId, fireId: 'fire-m' });
    expect(plan.kind === 'run' ? plan.prompt : '').toContain(`REPEAT of ${original}`);

    const kept = await call('POST', `/api/projects/${projectId}/debts/${original}/evidence`, {
      evidence: 'iss-101 is still checked out at 3 dirty files',
    });
    expect([kept.status, kept.body]).toEqual([201, { debt: original, evidence: true }]);
    const after = (await ledger()).body.open as Doc[];
    expect(after).toHaveLength(2);
    expect(after.find((d) => d.id === original)?.evidence).toEqual([
      {
        evidence: 'iss-101 is still checked out at 3 dirty files',
        by: ownerId,
        at: expect.any(String),
      },
    ]);
  });
});
