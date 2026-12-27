/**
 * ISS-2329 (FB-1629): a landed batch is judged by one QA run declared over every issue of it. The run
 * records on each, each issue's read names that run, an issue outside the declaration is refused with
 * the way to one run over all of them, and the release's roster judgement holds the same rule.
 *
 * @direct-test-of packages/core/src/issues/pattern-runs.ts
 * @direct-test-of packages/core/src/issues/criteria/store.ts
 * @direct-test-of packages/core/src/release-batch/roster-judgement.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { replaceCriteria } from '../../src/issues/criteria/service.js';
import { api } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestUser,
  rows,
  seedIssueStatus,
} from '../helpers/factories.js';
import { plantLiveBuild } from '../helpers/live-build.js';
import { projectBuiltFrom } from '../helpers/pattern-world.js';

const BUILT = '3333333333333333333333333333333333333333';
const BATCH = [11, 12, 13, 14, 15, 16, 17];

let projectId = '';
let box = '';
const ids = new Map<number, string>();
const sessions = new Map<string, string>();

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  plantLiveBuild('9999999999999999999999999999999999999999', { [BUILT]: true });
  const { mintPat } = await import('../../src/credentials/pat.js');
  const admin = await createTestUser({ verified: true });
  projectId = await projectBuiltFrom(admin.id, null);
  await addProjectMember(projectId, admin.id, 'admin');
  const deviceId = await createTestDevice(admin.id);
  await bindTestRunner(projectId, deviceId);
  box = (
    await mintPat({
      permissions: ['*'],
      userId: admin.id,
      name: 'box-batch-judge',
      deviceId,
      projectIds: [projectId],
    })
  ).plaintext;
  for (const seq of [...BATCH, 18, 19, 21, 22, 23]) {
    const issue = await createTestIssue(projectId, admin.id, seq, {
      status: 'in_progress',
      createdAt: new Date(),
      mergedAt: new Date(),
    });
    await replaceCriteria(issue.id, [
      { n: 1, statement: 'The site list shows each site name' },
      { n: 2, statement: 'The site list opens on its overview' },
    ]);
    await seedIssueStatus(issue.id, 'awaiting_release');
    ids.set(seq, issue.id);
  }
  const master = await api(box, 'POST', '/api/devices/me/master-session', {
    projectId,
    name: 'forge-master-batch',
    maxJobPanes: 3,
  });
  expect(master.status, JSON.stringify(master.body)).toBe(200);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const keys = (seqs: number[]) => seqs.map((s) => `ISS-${s}`);

/** `forge-runner run declare --role qa --issue a,b,…`: the box opens the run's session at core. */
async function declare(seqs: number[]) {
  const runId = randomUUID();
  const opened = await api(box, 'POST', '/api/devices/me/run-sessions', {
    projectId,
    runId,
    issueKeys: keys(seqs),
    name: 'judge the landed batch',
    role: 'qa',
  });
  expect(opened.status, JSON.stringify(opened.body)).toBe(200);
  sessions.set(runId, String((opened.body as Doc).sessionId));
  return runId;
}

/** `forge-runner run close`, the run's normal end: its session goes terminal and its leases with it. */
async function close(runId: string) {
  const res = await api(
    box,
    'POST',
    `/api/devices/me/run-sessions/${sessions.get(runId)}/close`,
    { outcome: 'ended' },
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

const verdict = (seq: number, run: string) =>
  api(box, 'POST', `/api/issues/${ids.get(seq)}/verdicts`, {
    criterion: 1,
    verdict: 'pass',
    reason: 'every site is listed by its name on the running build',
    identity: { kind: 'commit', sha: BUILT },
    evidence: ['sites.png'],
    run,
  });

const refusalsOf = (res: { body: unknown }) =>
  ((res.body as Doc).error?.refusals ?? []) as Array<{ code: string; detail: string }>;

async function runsReadOn(seq: number): Promise<Array<string | null>> {
  const read = await api(box, 'GET', `/api/issues/${ids.get(seq)}/criteria`);
  expect(read.status, JSON.stringify(read.body)).toBe(200);
  return ((read.body as Doc).criteria as Doc[]).map((c) => c.latest?.run ?? null);
}

const verdictCount = async (seq: number) =>
  (await db.execute(sql`SELECT 1 FROM criterion_verdicts WHERE issue_id = ${ids.get(seq)}`)).length;

let judge = '';

describe('ISS-2329 one QA run judges the whole batch', () => {
  it('records on each of the seven issues under one run, and each read names that run', async () => {
    judge = await declare(BATCH);
    for (const seq of BATCH) {
      const res = await verdict(seq, judge);
      expect(res.status, `ISS-${seq} ${JSON.stringify(res.body)}`).toBeLessThan(300);
    }
    for (const seq of BATCH) expect(await runsReadOn(seq)).toEqual([judge, null]);
  });

  it('refuses an issue outside the run, writing nothing, and says how one run covers it', async () => {
    const res = await verdict(18, judge);

    const [refusal] = refusalsOf(res);
    expect(refusal?.code).toBe('VERDICT_RUN_UNKNOWN');
    expect(await verdictCount(18)).toBe(0);
    expect(refusal?.detail).toContain('One run can be declared over several issues in one call');
    expect(refusal?.detail).toContain(`--issue ${keys([...BATCH, 18]).join(',')}`);
    expect(refusal?.detail).toContain(
      'a judge dispatched under a run reports the missing issues to its master, who closes that run and puts it on one run over all of them, instead of declaring another run itself',
    );
  });

  it('records a single-issue declaration as before, and a run over both issues on both', async () => {
    const single = await declare([19]);
    expect((await verdict(19, single)).status).toBeLessThan(300);

    const both = await declare([21, 22]);
    for (const seq of [21, 22]) expect((await verdict(seq, both)).status).toBeLessThan(300);
    expect(await runsReadOn(22)).toEqual([both, null]);
  });
});

describe('ISS-2329 the roster judgement records under its run by the same rule', () => {
  async function shipped(seqs: number[]) {
    const runId = randomUUID();
    const version = `0.7.${seqs[0]}`;
    const at = new Date().toISOString();
    await rows(sql`
      INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, finished_at, release_version, release_released_at, metadata)
      VALUES (${runId}, ${projectId}, 'system', 'completed', ${at}, ${at}, ${version}, ${at},
              ${JSON.stringify({ source: 'release-batch', finish: { commit: BUILT }, roster: seqs.map((s) => ids.get(s)) })}::jsonb)`);
    return version;
  }
  const roster = (version: string, seqs: number[], run: string) =>
    api(box, 'POST', `/api/projects/${projectId}/releases/${version}/roster-judgement`, {
      commit: BUILT,
      run,
      verdicts: seqs.map((s) => ({
        issue: `ISS-${s}`,
        criterion: 2,
        verdict: 'pass',
        reason: 'the list opens on its overview on the served build',
      })),
    });

  it('refuses the whole call for a roster issue the run does not cover, then records under one that does', async () => {
    const version = await shipped([11, 23]);
    await close(judge);
    const narrow = await declare([11]);

    const refused = await roster(version, [11, 23], narrow);
    const [refusal] = refusalsOf(refused);
    expect(refusal?.code, JSON.stringify(refused.body)).toBe('VERDICT_RUN_UNKNOWN');
    expect(refusal?.detail).toContain('not ISS-23');
    expect(await verdictCount(23)).toBe(0);
    expect(await runsReadOn(11)).toEqual([judge, null]);

    await close(narrow);
    const whole = await declare([11, 23]);
    const ok = await roster(version, [11, 23], whole);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect((await runsReadOn(11))[1]).toBe(whole);
    expect((await runsReadOn(23))[1]).toBe(whole);
  });
});
