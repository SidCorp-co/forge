/**
 * A release is judged once, on its served build, and ships on two measured answers (ISS-1638, owner
 * 2026-12-06, REQ-122 BC-11 to BC-15). Each criterion is planted so it goes red without its fix:
 *
 * - one judgement for the whole roster, at the commit the release shipped, a second or another
 *   commit refused by name, and a call with one verdict refused writes none of the others;
 * - ten minutes after the ship, health, smoke and Sentry are weighed once: a Sentry error first seen
 *   since the deploy files an urgent hotfix, a clear window files nothing, an unread one is said and
 *   files nothing;
 * - the issue's own test: newest red holds the close, net of its merge check's base-red (b67, ISS-2371);
 * - a red CI check unrelated to the gate is one cleanup debt, however often it is read.
 *
 * @direct-test-of packages/core/src/release-batch/roster-judgement.ts
 * @direct-test-of packages/core/src/release-batch/post-deploy-window.ts
 * @direct-test-of packages/core/src/release-batch/unrelated-red.ts
 * @direct-test-of packages/core/src/release-batch/version-routes.ts
 * @direct-test-of packages/core/src/issues/own-test-red.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const SHA = 'ab12'.repeat(10);
let token = '';
let userId = '';
let projectId = '';
let seq = 600;
let ver = 0;
let pdw: typeof import('../../src/release-batch/post-deploy-window.js');
let reds: typeof import('../../src/release-batch/unrelated-red.js');

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  pdw = await import('../../src/release-batch/post-deploy-window.js');
  reds = await import('../../src/release-batch/unrelated-red.js');
  await startQueue();
  const user = await createTestUser({ verified: true });
  userId = user.id;
  token = await userToken(user.id);
  projectId = (await createTestProject(user.id)).id;
  await addProjectMember(projectId, user.id, 'admin');
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const finishedAt = (commit: string) => ({
  requestId: randomUUID(),
  state: 'finished',
  commit,
  requestedBy: { type: 'user', id: userId, agency: 'agent' },
  version: 1,
});

/** A shipped release run of one rostered issue with one live criterion; `agoMin` minutes since it shipped. */
async function shipped(agoMin: number, realShip = false, criteria = 1) {
  ver += 1;
  const version = `0.9.${ver}`;
  const runId = randomUUID();
  const at = new Date(Date.now() - agoMin * 60_000).toISOString();
  await rows(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, finished_at, release_version, release_released_at, metadata)
    VALUES (${runId}, ${projectId}, 'system', 'completed', ${at}, ${at}, ${version}, ${at},
            ${JSON.stringify({ source: 'release-batch', finish: finishedAt(SHA) })}::jsonb)`);
  seq += 1;
  const issue = await createTestIssue(projectId, userId, seq, {
    status: 'awaiting_release',
    createdAt: new Date(),
    mergedAt: new Date(),
  });
  await rows(sql`UPDATE issues SET release_batch_run_id = ${runId} WHERE id = ${issue.id}`);
  for (let n = 1; n <= criteria; n += 1) {
    await rows(
      sql`INSERT INTO issue_criteria (issue_id, n, statement, position, created_at) VALUES (${issue.id}, ${n}, ${`it works ${n}`}, ${n - 1}, now() - interval '1 hour')`,
    );
  }
  // what a real ship leaves: the finish closes the roster, then the run's claims are let go, so no
  // issue still points at the run (ISS-1638 c1: the roster must be on the run, not on the claims)
  if (!realShip) return { version, runId, issue };
  const { closeRoster } = await import('../../src/release-batch/close-roster.js');
  const { releaseRunClaims } = await import('../../src/issues/index.js');
  const claimed = [
    { id: issue.id, status: 'awaiting_release' as const, reopenCount: 0, projectId },
  ];
  await closeRoster(claimed, runId, { type: 'user', id: userId, agency: 'human' }, undefined);
  await releaseRunClaims(runId);
  return { version, runId, issue };
}

const judge = (version: string, body: Doc) =>
  api(token, 'POST', `/api/projects/${projectId}/releases/${version}/roster-judgement`, body);

describe('a release is judged once for its whole roster, on its served build', () => {
  it('records every verdict at the shipped commit and refuses a second judgement', async () => {
    const r = await shipped(30, true);
    const ok = await judge(r.version, {
      commit: SHA,
      verdicts: [
        { issue: r.issue.key, criterion: 1, verdict: 'pass', reason: 'seen on the served build' },
      ],
    });
    expect([ok.status, (ok.body as Doc).verdicts?.length]).toEqual([201, 1]);
    const [v] = await rows<{ commit_sha: string; identity_kind: string }>(
      sql`SELECT commit_sha, identity_kind FROM criterion_verdicts WHERE issue_id = ${r.issue.id}`,
    );
    expect(v).toMatchObject({ commit_sha: SHA, identity_kind: 'commit' });
    const again = await judge(r.version, {
      commit: SHA,
      verdicts: [{ issue: r.issue.key, criterion: 1, verdict: 'pass', reason: 'x' }],
    });
    expect(JSON.stringify(again.body)).toContain('ROSTER_ALREADY_JUDGED');
  });

  it('refuses another build, an issue off the roster and an unshipped release by name', async () => {
    const r = await shipped(30, true);
    const one = [{ issue: r.issue.key, criterion: 1, verdict: 'pass', reason: 'x' }];
    expect(
      JSON.stringify((await judge(r.version, { commit: 'f'.repeat(40), verdicts: one })).body),
    ).toContain('ROSTER_NOT_RELEASE_HEAD');
    expect(
      JSON.stringify(
        (await judge(r.version, { commit: SHA, verdicts: [{ ...one[0], issue: 'ISS-99999' }] }))
          .body,
      ),
    ).toContain('ROSTER_ISSUE_NOT_ROSTERED');
    expect(JSON.stringify((await judge('9.9.9', { commit: SHA, verdicts: one })).body)).toContain(
      'ROSTER_RELEASE_NOT_SHIPPED',
    );
    expect(
      await rows(sql`SELECT 1 FROM criterion_verdicts WHERE issue_id = ${r.issue.id}`),
    ).toHaveLength(0);
  });

  it('a call whose fifth verdict is refused writes none of the four before it (FB-1541)', async () => {
    const r = await shipped(30, true, 5);
    const pass = await api(token, 'POST', `/api/issues/${r.issue.id}/verdicts`, {
      criterion: 5,
      verdict: 'pass',
      reason: 'seen on the served build',
      identity: { kind: 'commit', sha: SHA },
    });
    expect(pass.status).toBe(201);
    const four = [1, 2, 3, 4].map((criterion) => ({
      issue: r.issue.key,
      criterion,
      verdict: 'pass',
      reason: 'seen',
    }));
    const refused = await judge(r.version, {
      commit: SHA,
      verdicts: [...four, { issue: r.issue.key, criterion: 5, verdict: 'skipped', reason: 'no' }],
    });
    const body = JSON.stringify(refused.body);
    expect(body).toContain('VERDICT_SKIP_OVER_PASS');
    expect(
      await rows(sql`SELECT 1 FROM criterion_verdicts WHERE issue_id = ${r.issue.id}`),
    ).toHaveLength(1);
    expect(body).toContain('/verdicts/4');
    expect(body).toContain('None of the 5 verdicts of this call was written');
    const ok = await judge(r.version, { commit: SHA, verdicts: four });
    expect([ok.status, (ok.body as Doc).verdicts?.length]).toEqual([201, 4]);
  });

  it('judges a recorded release at the head its page names, a whole commit extending it', async () => {
    const proxy = (await createTestProject(userId)).id;
    await seedProjectDocument(proxy, userId, {
      environments: {
        live: { tier: 'production', deployment: { mode: 'external', target: 'proxy-deploy' } },
      },
      defaultBranch: 'main',
    });
    const at = (path: string) => `/api/projects/${proxy}${path}`;
    const judge = (body: Doc) => api(token, 'POST', at('/releases/0.7.0/roster-judgement'), body);
    seq += 1;
    const issue = await createTestIssue(proxy, userId, seq, {
      status: 'awaiting_release',
      createdAt: new Date(),
      mergedAt: new Date(),
    });
    await rows(
      sql`INSERT INTO issue_criteria (issue_id, n, statement, position, created_at) VALUES (${issue.id}, 1, 'it works', 0, now() - interval '1 hour')`,
    );
    const recorded = await api(token, 'POST', at('/release-records'), {
      issueIds: [issue.id],
      version: '0.7.0',
      commit: SHA.slice(0, 7),
      account: 'proxy 0.7.0 deployed by its own pipeline; read live at /health.',
    });
    expect(recorded.status, JSON.stringify(recorded.body)).toBe(201);
    const page = await api(token, 'GET', at('/releases/0.7.0'));
    expect((page.body as Doc).release?.head).toBe(SHA.slice(0, 7));

    const ok = await judge({
      commit: SHA,
      verdicts: [{ issue: issue.key, criterion: 1, verdict: 'pass', reason: 'seen live' }],
    });

    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const other = await judge({
      commit: 'f'.repeat(40),
      verdicts: [{ issue: issue.key, criterion: 1, verdict: 'pass', reason: 'x' }],
    });
    expect(JSON.stringify(other.body)).toContain('ROSTER_NOT_RELEASE_HEAD');
  });

  it('judges a shipped release whose issues no longer point at its run, and names a run that kept no roster', async () => {
    const r = await shipped(30, true);
    const [row] = await rows<{ release_batch_run_id: string | null }>(
      sql`SELECT release_batch_run_id FROM issues WHERE id = ${r.issue.id}`,
    );
    expect(row?.release_batch_run_id).toBeNull();
    const old = await shipped(30, true);
    await rows(
      sql`UPDATE pipeline_runs SET metadata = metadata - 'roster' WHERE id = ${old.runId}`,
    );
    expect(
      JSON.stringify(
        (
          await judge(old.version, {
            commit: SHA,
            verdicts: [{ issue: old.issue.key, criterion: 1, verdict: 'pass', reason: 'x' }],
          })
        ).body,
      ),
    ).toContain('ROSTER_NOT_RECORDED');
  });
});

const readers = (
  over: Partial<
    Record<
      'health' | 'smoke' | 'errors',
      import('../../src/release-batch/post-deploy-window.js').WindowReading
    >
  >,
) => ({
  health: async () => over.health ?? { state: 'ok' as const },
  smoke: async () => over.smoke ?? { state: 'ok' as const },
  errors: async () => over.errors ?? { state: 'ok' as const },
});
const hotfixOf = async (runId: string) =>
  rows<{ priority: string }>(
    sql`SELECT priority FROM issues WHERE detector_key = ${`deploy-break/${runId}`}`,
  );
const postDeployOf = async (runId: string) =>
  (
    await rows<{ pd: Doc }>(
      sql`SELECT metadata -> 'postDeploy' AS pd FROM pipeline_runs WHERE id = ${runId}`,
    )
  )[0]?.pd;
const noReds = async () => 0;

describe('ten minutes after a ship, health, smoke and Sentry are weighed once', () => {
  it('a Sentry error first seen since the deploy files an urgent hotfix, once', async () => {
    const r = await shipped(11);
    const broke = readers({
      errors: { state: 'broke', detail: '1 error(s) first seen since the deploy: PX-1' },
    });
    expect(
      (await pdw.weighPostDeployWindows(new Date(), broke, noReds)).broke,
    ).toBeGreaterThanOrEqual(1);
    expect((await hotfixOf(r.runId)).map((h) => h.priority)).toEqual(['critical']);
    expect((await postDeployOf(r.runId))?.clear).toBe(false);
    await pdw.weighPostDeployWindows(new Date(), broke, noReds);
    expect(await hotfixOf(r.runId)).toHaveLength(1);
  });

  it('a clear window files nothing, and an unread one is said and files nothing', async () => {
    const clear = await shipped(12);
    const unread = await shipped(13);
    await pdw.weighPostDeployWindows(
      new Date(),
      {
        health: async (f) =>
          f.runId === unread.runId
            ? { state: 'unread', detail: 'probe answered nothing' }
            : { state: 'ok' },
        smoke: async () => ({ state: 'ok' }),
        errors: async () => ({ state: 'ok' }),
      },
      noReds,
    );
    expect(await hotfixOf(clear.runId)).toHaveLength(0);
    expect((await postDeployOf(clear.runId))?.clear).toBe(true);
    expect(await hotfixOf(unread.runId)).toHaveLength(0);
    expect((await postDeployOf(unread.runId))?.unread).toEqual(['health: probe answered nothing']);
  });

  it('a ship still inside its ten minutes is not weighed yet', async () => {
    const r = await shipped(3);
    await pdw.weighPostDeployWindows(
      new Date(),
      readers({ health: { state: 'broke', detail: '503' } }),
      noReds,
    );
    expect(await postDeployOf(r.runId)).toBeNull();
    expect(await hotfixOf(r.runId)).toHaveLength(0);
  });
});

describe("the issue's own test is the second answer", () => {
  const check = (issueId: string, result: 'pass' | 'fail', minute: number) =>
    rows(sql`
      INSERT INTO issue_check_runs (id, issue_id, kind, name, scope, command, files, result, duration_ms, started_at, head_sha, via, recorded_by)
      VALUES (${randomUUID()}, ${issueId}, 'tests', 'direct', 'core', 'vitest', '[]'::jsonb, ${result}, 1000,
              ${new Date(Date.UTC(2026, 11, 1, 0, minute)).toISOString()}, ${SHA}, 'report', ${userId})`);
  const close = async (id: string) =>
    api(token, 'POST', `/api/issues/${id}/transition`, { toStatus: 'closed' });

  it('a newest red test holds the close, and recorded green after it lets it through', async () => {
    const r = await shipped(30);
    await check(r.issue.id, 'fail', 1);
    const held = await close(r.issue.id);
    expect(held.status).toBe(422);
    expect(JSON.stringify(held.body)).toContain('its own test is red');
    await check(r.issue.id, 'pass', 2);
    expect(JSON.stringify((await close(r.issue.id)).body)).not.toContain('its own test is red');
  });

  const BASE_RED = 'packages/core/tests/integration/support-archive-project-e2e.test.ts';
  const OWN_RED = 'packages/core/tests/integration/own-change-e2e.test.ts';
  const mergeChecked = async (issueId: string, extra: { key: string; value: string }[]) => {
    const at = new Date(Date.UTC(2026, 11, 29, 18, 28)).toISOString();
    const files = [BASE_RED, OWN_RED, ...Array.from({ length: 146 }, (_, i) => `t/f${i}.test.ts`)];
    for (const [name, result, minute, ran] of [
      ['direct-tests', 'pass', 4, ['t/d.test.ts']],
      ['integration-tests', 'fail', 5, files],
    ] as const) {
      await rows(sql`
        INSERT INTO issue_check_runs (id, issue_id, kind, name, scope, command, files, result, duration_ms, started_at, head_sha, via, recorded_by, created_at)
        VALUES (${randomUUID()}, ${issueId}, 'tests', ${name}, '@forge/core', 'vitest', ${JSON.stringify(ran)}::jsonb, ${result}, 1000,
                ${new Date(Date.UTC(2026, 11, 29, 18, minute)).toISOString()}, ${SHA}, 'merge-check', ${userId}, ${at})`);
    }
    const { writeCoreRecord } = await import('../../src/issues/record-events/store.js');
    const { db } = await import('../../src/db/client.js');
    await writeCoreRecord(db as never, {
      issueId,
      actor: { type: 'user', id: userId, agency: 'agent' },
      kind: 'verification',
      fields: [
        { key: 'lead', value: `Merge check passed at ${SHA.slice(0, 12)} on dev` },
        { key: 'check', value: 'merge' },
        { key: 'result', value: 'pass' },
        { key: 'head', value: SHA },
        ...extra,
      ],
    });
  };

  it('a merge check red its own report classified base-red does not hold the close (ISS-2371)', async () => {
    const r = await shipped(30);
    await mergeChecked(r.issue.id, [
      {
        key: 'base-red',
        value: `1 red at the merge base too, not this change's: ${BASE_RED} (fail at ${SHA.slice(0, 12)}, fail at ${'cd34'.repeat(3)})`,
      },
    ]);
    expect(JSON.stringify((await close(r.issue.id)).body)).not.toContain('its own test is red');
  });

  it('a branch-red file passed as debt, or a red no record at its head classified, still holds, naming it (ISS-2371)', async () => {
    const debt = await shipped(30);
    await mergeChecked(debt.issue.id, [
      {
        key: 'debts',
        value: '1 recorded as cleanup debt: red `integration-tests` passed, debt d1',
      },
      {
        key: 'branch-red',
        value: `1 red again at ${SHA.slice(0, 12)}, this change's own: ${OWN_RED} (green at the merge base)`,
      },
    ]);
    const held = JSON.stringify((await close(debt.issue.id)).body);
    expect(held).toContain('its own test is red');
    expect(held).toContain(OWN_RED);
    const bare = await shipped(30);
    await mergeChecked(bare.issue.id, []);
    const unclassed = JSON.stringify((await close(bare.issue.id)).body);
    expect(unclassed).toContain('its own test is red');
    expect(unclassed).toContain(BASE_RED);
  });
});

describe('a red CI check unrelated to the gate is cleanup debt, never a block', () => {
  it('records each unrelated red once, leaves the gate check and the greens out', async () => {
    const run = (name: string, conclusion: string) => ({
      id: name,
      name,
      status: 'completed',
      conclusion,
      headSha: SHA,
      startedAt: '2026-12-06T00:00:00Z',
    });
    const deps = {
      readChecks: async () =>
        [run('lint', 'failure'), run('whole-suite', 'failure'), run('build', 'success')] as never,
      declaredGate: async () => 'whole-suite',
    };
    expect(await reds.recordUnrelatedReds(projectId, SHA, deps)).toBe(1);
    expect(await reds.recordUnrelatedReds(projectId, SHA, deps)).toBe(0);
    const debts = await rows<{ check: string }>(
      sql`SELECT check_name AS check FROM delivery_debts WHERE project_id = ${projectId}`,
    );
    expect(debts.map((d) => d.check)).toEqual(['ci:lint']);
  });
});
