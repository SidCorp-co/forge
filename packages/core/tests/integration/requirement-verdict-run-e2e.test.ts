/**
 * A verdict at the requirement names the run that took it, as a verdict on an issue criterion does
 * (REQ-79 judge K157 on dev, ISS-808 fixture): the requirement door's strict body refused `run`, so a
 * declared judge's business-criterion verdicts were nobody's run. The `run` is the same field and is
 * held to the same rule as an issue verdict's (`issues/pattern-runs.ts:runOfCall`): it names a live
 * run of the calling box on this project, a person's call names none, and a box's call naming none
 * records none. Through the app's own routes, against real Postgres.
 *
 * @direct-test-of packages/core/src/requirements/verdicts.ts
 * @direct-test-of packages/core/src/requirements/verdict-routes.ts
 * @direct-test-of packages/core/src/issues/criteria/recording-session.ts
 * @direct-test-of packages/core/src/db/schema-requirement-verdicts.ts
 * @direct-test-of packages/core/src/issues/pattern-runs.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
  makeAgreeReady,
} from '../helpers/factories.js';
import { plantLiveBuild } from '../helpers/live-build.js';

const LIVE = '9999999999999999999999999999999999999999';
const SHIPPED = '1111111111111111111111111111111111111111';

let projectId = '';
let person = '';
let box = '';
let req = '';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  plantLiveBuild(LIVE, { [SHIPPED]: true });
  const { mintPat } = await import('../../src/credentials/pat.js');
  const owner = await createTestUser({ verified: true });
  projectId = (await createTestProject(owner.id)).id;
  await addProjectMember(projectId, owner.id, 'admin');
  person = await userToken(owner.id);
  const deviceId = await createTestDevice(owner.id);
  await bindTestRunner(projectId, deviceId);
  box = (
    await mintPat({
      permissions: ['*'],
      userId: owner.id,
      name: 'box-judge',
      deviceId,
      projectIds: [projectId],
    })
  ).plaintext;
  await createTestIssue(projectId, owner.id, 808, { status: 'in_progress', createdAt: new Date() });
  const master = await api(box, 'POST', '/api/devices/me/master-session', {
    projectId,
    name: 'forge-master-requirements',
    maxJobPanes: 2,
  });
  expect(master.status, JSON.stringify(master.body)).toBe(200);
  req = await agreedRequirement(owner.id);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

async function ok(r: Promise<{ status: number; body: unknown }>): Promise<Doc> {
  const res = await r;
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body as Doc;
}

async function agreedRequirement(ownerId: string): Promise<string> {
  const on = (path: string, body: unknown) =>
    api(person, 'POST', `/api/projects/${projectId}${path}`, body);
  const created = await ok(
    on('/requirements', {
      title: 'Fast delivery',
      reason: 'planted',
      criteria: [{ body: 'A change lands when it builds' }],
    }),
  );
  const key = String(created.key);
  await makeAgreeReady(projectId, Number(key.slice(4)), ownerId);
  await ok(on(`/requirements/${key}/revisions/1/propose`, {}));
  await ok(on(`/requirements/${key}/revisions/1/accept`, { reason: 'Accepted for this test.' }));
  await ok(on(`/requirements/${key}/agree`, { revision: 1, reason: 'Agreed for this test.' }));
  return key;
}

/** `forge-runner run declare --role qa` over the fixture issue: the box opens the run's session. */
async function declareJudge(): Promise<{ runId: string; sessionId: string }> {
  const runId = randomUUID();
  const opened = await api(box, 'POST', '/api/devices/me/run-sessions', {
    projectId,
    runId,
    issueKeys: ['ISS-808'],
    name: 'iss-808-judge',
    role: 'qa',
  });
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  return { runId, sessionId: String((opened.body as Doc).sessionId) };
}

const judge = (credential: string, more: Record<string, unknown> = {}) =>
  api(credential, 'POST', `/api/projects/${projectId}/requirements/${req}/verdicts`, {
    criterion: 'BC-1',
    verdict: 'pass',
    reason: 'pass on the running build',
    identity: { kind: 'commit', sha: SHIPPED },
    evidence: ['https://forge-dev.example/clips/land.webm'],
    ...more,
  });

const refusalsOf = (res: { body: unknown }) =>
  ((res.body as Doc).error?.refusals ?? []) as Array<{
    code: string;
    path: string;
    detail: string;
  }>;

async function recordedRuns(): Promise<Array<string | null>> {
  const rows = (await db.execute(sql`
    SELECT run_session_id FROM requirement_criterion_verdicts ORDER BY created_at
  `)) as unknown as Array<{ run_session_id: string | null }>;
  return rows.map((r) => r.run_session_id);
}

/** The judge the first case declares over ISS-808, which stays live: the issue holds one run at a time. */
let declared = { runId: '', sessionId: '' };

describe('a verdict at the requirement names the run that took it, as an issue verdict does', () => {
  it("records the declared run the box's call names, and the list answers it", async () => {
    const before = (await recordedRuns()).length;
    declared = await declareJudge();
    const { runId, sessionId } = declared;

    const res = await judge(box, { run: runId });

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await recordedRuns()).slice(before)).toEqual([sessionId]);
    const listed = await ok(
      api(box, 'GET', `/api/projects/${projectId}/requirements/${req}/verdicts`),
    );
    const mine = (listed.verdicts as Doc[]).find((v) => v.id === (res.body as Doc).verdictId);
    expect(mine?.run).toBe(sessionId);
  });

  it("refuses a run that is no live run of this box, by the issue door's code, writing nothing", async () => {
    const before = await recordedRuns();
    const stray = randomUUID();

    const res = await judge(box, { run: stray });

    expect(res.status).toBe(422);
    const [refusal] = refusalsOf(res);
    expect([refusal?.code, refusal?.path]).toEqual(['VERDICT_RUN_UNKNOWN', '/run']);
    expect(refusal?.detail).toContain(`\`run\` ${stray} is no live session of this box`);
    expect(await recordedRuns()).toEqual(before);
  });

  // ISS-998: a box names a run by its first eight characters, and a refusal names the whole ids it wants
  it('records the declared run its first eight characters name, as the box names it', async () => {
    const before = (await recordedRuns()).length;
    const { runId, sessionId } = declared;

    const res = await judge(box, { run: runId.slice(0, 8) });

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await recordedRuns()).slice(before)).toEqual([sessionId]);
  });

  it('refuses a run naming none, listing the live runs this box declared on this project', async () => {
    const { runId } = declared;

    const res = await judge(box, { run: 'iss-1-0a1b2c3d-stray' });

    const [refusal] = refusalsOf(res);
    expect(refusal?.code).toBe('VERDICT_RUN_UNKNOWN');
    expect(refusal?.detail).toContain('the live runs this box declared on this project are ');
    expect(refusal?.detail).toContain(`${runId} (over ISS-808)`);
  });

  it("refuses a run on a person's call: a person is no run", async () => {
    const before = await recordedRuns();

    const res = await judge(person, { run: randomUUID() });

    expect(res.status).toBe(422);
    expect(refusalsOf(res).map((r) => r.code)).toEqual(['VERDICT_RUN_UNKNOWN']);
    expect(refusalsOf(res)[0]?.detail).toContain("a person's credential");
    expect(await recordedRuns()).toEqual(before);
  });

  it("records no run where the box's call names none", async () => {
    const before = (await recordedRuns()).length;

    const res = await judge(box);

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await recordedRuns()).slice(before)).toEqual([null]);
  });
});

describe('the verdict list says what each row is worth (ISS-2276, FB-1500)', () => {
  const list = async () =>
    (
      (await ok(api(person, 'GET', `/api/projects/${projectId}/requirements/${req}/verdicts`)))
        .verdicts as Array<Record<string, unknown>>
    ).reverse();

  it('keeps the identity a skip names and displaces no pass with it', async () => {
    expect((await judge(person)).status).toBe(201);
    const skip = await judge(person, {
      verdict: 'skipped',
      evidence: [],
      identity: { kind: 'commit', sha: SHIPPED },
    });
    expect(skip.status, JSON.stringify(skip.body)).toBe(201);
    expect((skip.body as Doc).counts).toBe(false);

    const rows = await list();
    const [pass, kept] = rows.slice(-2);
    expect(kept).toMatchObject({ verdict: 'skipped', commit: SHIPPED, counts: false });
    expect(String(kept?.notCounted)).toContain('judges nothing');
    expect(pass).toMatchObject({ verdict: 'pass', counts: true, notCounted: null });
  });

  it("gives the coverage's reason on a pass it does not count, and says `run` is a session", async () => {
    const elsewhere = '3'.repeat(40);
    expect((await judge(person, { identity: { kind: 'commit', sha: elsewhere } })).status).toBe(
      201,
    );
    const rows = await list();
    expect(rows.at(-1)).toMatchObject({ counts: false, runIs: null });
    expect(rows.at(-1)?.notCounted).toEqual(expect.any(String));
    expect(rows.find((r) => r.run !== null)).toMatchObject({ runIs: 'session' });
  });

  it('warns where a skip names an identity it cannot keep', async () => {
    const skip = await judge(person, {
      verdict: 'skipped',
      evidence: [],
      identity: { kind: 'release', version: '9.9.9' },
    });
    expect(skip.status, JSON.stringify(skip.body)).toBe(201);
    expect((skip.body as Doc).warnings).toMatchObject([
      { code: 'REQUIREMENT_VERDICT_IDENTITY_NOT_KEPT' },
    ]);
  });
});
