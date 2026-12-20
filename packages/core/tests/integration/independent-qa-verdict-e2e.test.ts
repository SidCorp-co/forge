/**
 * Independent QA holds in the kernel, not in prompt text (ISS-475, REQ-36 BC-16, REQ-74 BC-2,
 * REQ-45 BC-1). Under `qa: independent` a verdict counts only where a run other than the building
 * run recorded it: the building run's own pass or short is refused by name, VERDICT_BY_BUILDER, and
 * nothing is written (REQ-137 BC-4, ISS-1993), where gate builder_verdict is enforced. Who recorded it is the run session the
 * write resolves (`run`, else the session holding the issue's lease on the caller's box), and the
 * building run is the one that took the issue before its work landed, so a judge run declared over
 * the issue at awaiting_release, on the builder's own box, is not it and its pass counts. The move to
 * awaiting_release still asks no verdict. Through the app's own routes, against real Postgres.
 *
 * @direct-test-of packages/core/src/issues/built-by.ts
 * @direct-test-of packages/core/src/issues/criteria/verdict-record.ts
 */

import { randomUUID } from 'node:crypto';
import {
  RUN_GROUP_METADATA_KEY,
  RUN_ISSUE_STATUSES_METADATA_KEY,
} from '@forge/contracts/agent-sessions';
import { BUILDER_PASS_CUTOVER } from '@forge/contracts/verified-rule';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { db } from '../../src/db/client.js';
import { withKernelMarker } from '../../src/db/kernel-marker.js';
import { DEFAULT_POLICY } from '../../src/project-config/default-policy.js';
import { api, userToken } from '../helpers/api.js';
import type { Doc } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
  makeAgreeReady,
  rows,
  truncateAll,
} from '../helpers/factories.js';
import { plantLiveBuild } from '../helpers/live-build.js';
import { declareControls } from '../helpers/project-controls.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const NEW = '2222222222222222222222222222222222222222';
const LIVE = '9999999999999999999999999999999999999999';
const PROBE = {
  kind: 'command',
  command: { argv: ['pnpm', 'test', 'reminders'] },
  expect: { exitCode: 0 },
};

let projectId: string;
let ownerId: string;
let token: string;
let box: string;
let boxToken: string;
let seq = 0;
let unplant: (() => void) | null = null;

async function world(qa: 'independent' | 'self') {
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId, { policy: { ...DEFAULT_POLICY, qa } })).id;
  // REQ-79 r6: builder_verdict is strict's now; this test asks for it
  await declareControls(projectId, ownerId, {
    gates: { overrides: { builder_verdict: 'enforce' } },
  });
  await addProjectMember(projectId, ownerId, 'admin');
  token = await userToken(ownerId);
  box = await createTestDevice(ownerId);
  boxToken = (await mintPat({ permissions: ['*'], userId: ownerId, name: 'box', deviceId: box }))
    .plaintext;
}

beforeEach(async () => {
  await truncateAll();
  await world('independent');
  unplant = plantLiveBuild(LIVE, { [NEW]: true });
});

afterEach(() => {
  unplant?.();
  unplant = null;
});

async function ok(r: Promise<{ status: number; body: unknown }>): Promise<Doc> {
  const res = await r;
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body as Doc;
}

const onProject = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  api(token, method, `/api/projects/${projectId}${path}`, body);

async function agreedRequirement(): Promise<string> {
  const created = await ok(
    onProject('POST', '/requirements', {
      title: 'Reminders',
      reason: 'planted',
      criteria: [{ body: 'A nurse sees the reminder' }, { body: 'A doctor sees the report' }],
    }),
  );
  const key = String(created.key);
  await makeAgreeReady(projectId, Number(key.slice(4)), ownerId);
  await ok(onProject('POST', `/requirements/${key}/revisions/1/propose`, {}));
  await ok(
    onProject('POST', `/requirements/${key}/revisions/1/accept`, {
      reason: 'Accepted for this test.',
    }),
  );
  await ok(
    onProject('POST', `/requirements/${key}/agree`, {
      revision: 1,
      reason: 'Agreed with the owner for this test.',
    }),
  );
  return key;
}

/**
 * An in_progress issue delivering `req`, its two criteria traced to BC-1 and BC-2, criterion 1
 * observable and criterion 2 a code property in its design.
 */
async function issueTracing(req: string): Promise<{ id: string; key: string }> {
  seq += 1;
  const issue = await createTestIssue(projectId, ownerId, seq, {
    status: 'in_progress',
    createdAt: new Date(),
  });
  await ok(onProject('POST', `/requirements/${req}/issues`, { issue: issue.key }));
  await ok(
    api(token, 'POST', `/api/issues/${issue.id}/criteria/traces`, { codes: ['BC-1', 'BC-2'] }),
  );
  await ok(
    api(token, 'PUT', `/api/issues/${issue.id}/design`, {
      criteria: [
        { criterion: 1, class: 'observable', pattern: null, proof: 'the reminders probe' },
        { criterion: 2, class: 'code_property', pattern: null, proof: 'the review reads the diff' },
      ],
      modules: [],
      contracts: [],
    }),
  );
  return issue;
}

/**
 * A run session on the box, declared over `key` while the issue stood at `openedAt`, as a box opens
 * one (`devices/run-session.ts`); `lease` gives it the issue's lease. Answers its session and the
 * box's own run id for it.
 */
async function declaredRun(
  key: string,
  openedAt: string,
  lease: boolean,
): Promise<{ session: string; boxRunId: string }> {
  const boxRunId = randomUUID();
  const runId = randomUUID();
  const metadata = {
    boxRunId,
    [RUN_GROUP_METADATA_KEY]: [key],
    [RUN_ISSUE_STATUSES_METADATA_KEY]: { [key]: openedAt },
  };
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, metadata)
    VALUES (${runId}, ${projectId}, 'system', 'running', now(), ${JSON.stringify(metadata)}::jsonb)`);
  const [s] = await rows<{ id: string }>(sql`
    INSERT INTO agent_sessions (project_id, device_id, pipeline_run_id, kind, status, started_at, created_at)
    VALUES (${projectId}, ${box}, ${runId}, 'run_session', 'running', now() - interval '1 minute', now() - interval '1 minute')
    RETURNING id`);
  if (!s) throw new Error('no run session seeded');
  if (lease) {
    await db.execute(sql`
      INSERT INTO issue_leases (project_id, issue_key, device_id, session_id, run_id)
      VALUES (${projectId}, ${key}, ${box}, ${s.id}, ${runId})
      ON CONFLICT (project_id, issue_key)
      DO UPDATE SET device_id = EXCLUDED.device_id, session_id = EXCLUDED.session_id,
                    run_id = EXCLUDED.run_id, acquired_at = now()`);
  }
  return { session: s.id, boxRunId };
}

/** A verdict on criterion `n`, sent with `as`'s credential; `run` names the run sending it. */
function verdict(
  issueId: string,
  n: number,
  value: 'pass' | 'short' | 'fail' | 'skipped',
  extra: Doc = {},
  as = boxToken,
) {
  const observable = n === 1;
  return api(as, 'POST', `/api/issues/${issueId}/verdicts`, {
    criterion: n,
    verdict: value,
    reason: `${value} on the running build`,
    identity: { kind: 'commit', sha: NEW },
    ...(value === 'skipped' ? {} : { evidence: ['shot.png'] }),
    ...(observable && value !== 'skipped'
      ? { probe: PROBE, withoutClip: 'judged by command' }
      : {}),
    ...(observable ? {} : { judge: 'review' }),
    ...extra,
  });
}

type Bc = { code: string; verdict: string; issues: { notCounted: string | null }[] };
async function bc(req: string, code: string): Promise<Bc> {
  const d = (await ok(onProject('GET', `/requirements/${req}`))) as {
    standing: { coverage: Bc[] };
  };
  return d.standing.coverage.find((c) => c.code === code) as Bc;
}

async function recordedSession(verdictId: string): Promise<string | null> {
  const [r] = await rows<{ run_session_id: string | null }>(
    sql`SELECT run_session_id FROM criterion_verdicts WHERE id = ${verdictId}`,
  );
  return r?.run_session_id ?? null;
}

const codes = (res: { body: unknown }): string[] =>
  (((res.body as Doc).error?.refusals ?? []) as Doc[]).map((r) => String(r.code));

/** The write the builder's own pass or short gets: refused by name, nothing kept (ISS-1993, REQ-137 BC-4). */
async function refusedAsBuilder(
  issueId: string,
  res: { status: number; body: unknown },
  detail?: string[],
): Promise<void> {
  expect(res.status, JSON.stringify(res.body)).toBe(422);
  expect(codes(res)).toEqual(['VERDICT_BY_BUILDER']);
  const refusal = (((res.body as Doc).error?.refusals ?? []) as Doc[])[0] as Doc;
  expect(String(refusal.detail)).toContain('Nothing was written.');
  for (const part of detail ?? []) expect(String(refusal.detail)).toContain(part);
  const [n] = await rows<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM criterion_verdicts WHERE issue_id = ${issueId} AND verdict <> 'fail'`,
  );
  expect(n?.n, 'the refused pass or short left no row').toBe(0);
}

describe('c1: the building run records no pass or short of its own work: refused by name VERDICT_BY_BUILDER', () => {
  it("refuses the building run's pass on an observable criterion by name, writing nothing, and the count reads it unproven", async () => {
    const req = await agreedRequirement();
    const issue = await issueTracing(req);
    await declaredRun(issue.key, 'open', true);

    await refusedAsBuilder(issue.id, await verdict(issue.id, 1, 'pass'));

    expect((await bc(req, 'BC-1')).verdict).toBe('not_judged');
    const events = await ok(api(token, 'GET', `/api/issues/${issue.id}/events?kind=verdict`));
    expect(events.items as Doc[], 'no verdict event was left by the refusal').toEqual([]);
  });

  it("the building run's refused pass leaves nothing to start counting once a judge takes the issue's lease from it", async () => {
    const req = await agreedRequirement();
    const issue = await issueTracing(req);
    await declaredRun(issue.key, 'open', true);
    await refusedAsBuilder(issue.id, await verdict(issue.id, 1, 'pass'));
    const judge = await declaredRun(issue.key, 'awaiting_release', true);
    // the judge's run opened after the builder's verdict, as a release judge's does
    await db.execute(
      sql`UPDATE agent_sessions SET created_at = now() + interval '1 minute' WHERE id = ${judge.session}`,
    );

    const one = await bc(req, 'BC-1');

    expect(one.verdict).toBe('not_judged');
  });

  it('refuses a short the same, and takes a fail and a skip: a fail is taken from whoever writes it', async () => {
    const req = await agreedRequirement();
    const issue = await issueTracing(req);
    await declaredRun(issue.key, 'in_progress', true);

    await refusedAsBuilder(issue.id, await verdict(issue.id, 1, 'short'));
    expect((await ok(verdict(issue.id, 1, 'skipped'))).notCounted).toBeNull();
    expect((await ok(verdict(issue.id, 1, 'fail'))).notCounted).toBeNull();
    expect((await bc(req, 'BC-1')).verdict).toBe('failing');
  });

  it("refuses the building run's pass on a code property too: no builder's pass is recorded", async () => {
    const req = await agreedRequirement();
    const issue = await issueTracing(req);
    await declaredRun(issue.key, 'open', true);

    await refusedAsBuilder(issue.id, await verdict(issue.id, 2, 'pass'));
    expect((await bc(req, 'BC-2')).verdict).toBe('not_judged');
  });

  it('under qa: self the same pass is refused as well (ISS-683, REQ-74 BC-2, ISS-1993)', async () => {
    await truncateAll();
    await world('self');
    const req = await agreedRequirement();
    const issue = await issueTracing(req);
    await declaredRun(issue.key, 'open', true);

    const res = await verdict(issue.id, 1, 'pass');
    if (Date.now() < Date.parse(BUILDER_PASS_CUTOVER)) {
      // before the cutover the pass still counts, marked (BUILDER_PASS_CUTOVER)
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    } else {
      await refusedAsBuilder(issue.id, res);
      expect((await bc(req, 'BC-1')).verdict).toBe('not_judged');
    }
  });

  it('refuses a run naming no live run of the box, and a run named on a person’s credential, with nothing written', async () => {
    const req = await agreedRequirement();
    const issue = await issueTracing(req);

    const unknown = await verdict(issue.id, 1, 'pass', { run: 'no-such-run' });
    const person = await verdict(issue.id, 1, 'pass', { run: 'no-such-run' }, token);

    expect(unknown.status, JSON.stringify(unknown.body)).toBe(422);
    expect(codes(unknown)).toEqual(['VERDICT_RUN_UNKNOWN']);
    expect(codes(person)).toEqual(['VERDICT_RUN_UNKNOWN']);
    const [n] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM criterion_verdicts WHERE issue_id = ${issue.id}`,
    );
    expect(n?.n).toBe(0);
  });
});

// adminhub-api, 2026-10-27: judge run bc3a1c72 (box run 4a73a09c) was declared at 07:04 over
// ISS-23/24, merged at 06:45 and 06:50 but still `in_progress` (`developed` is refused
// ISSUE_STATUS_LEGACY), so the run's opening status read it as the builder and 13 passes did not
// count, the detail saying only "recorded by the run that built this issue"
describe('a run declared after the work landed is not its builder, whatever status word it opened at', () => {
  const mergedEarlier = (issueId: string) =>
    db.execute(sql`
      UPDATE issues SET merged_at = now() - interval '10 minutes', merged_commit_sha = ${NEW}
       WHERE id = ${issueId}`);

  it('counts the pass of a judge declared over an in_progress issue whose merge was recorded before it', async () => {
    const req = await agreedRequirement();
    const issue = await issueTracing(req);
    await declaredRun(issue.key, 'open', true);
    await mergedEarlier(issue.id);
    const judge = await declaredRun(issue.key, 'in_progress', true);

    const res = await ok(verdict(issue.id, 1, 'pass'));

    expect(res.notCounted).toBeNull();
    expect(await recordedSession(String(res.verdictId))).toBe(judge.session);
    expect(await bc(req, 'BC-1')).toMatchObject({ verdict: 'passing' });
  });

  it('names the status a run was declared over before the work landed, and the way out', async () => {
    const req = await agreedRequirement();
    const issue = await issueTracing(req);
    await declaredRun(issue.key, 'in_progress', true);

    await refusedAsBuilder(issue.id, await verdict(issue.id, 1, 'pass'), [
      'declared while this issue stood at `in_progress` with no merge recorded',
      '`awaiting_release`',
      'declare a new judge run',
    ]);
  });

  it("reads a run declared after a design approval's stamp alone as the builder: that stamp lands no code", async () => {
    const req = await agreedRequirement();
    const issue = await issueTracing(req);
    await db.execute(sql`
      UPDATE issues SET merged_at = now() - interval '10 minutes',
             merged_artifacts = ${JSON.stringify([{ surface: 'design', ref: 'checkout@rev2', change: 'changed' }])}::jsonb
       WHERE id = ${issue.id}`);
    await declaredRun(issue.key, 'in_progress', true);

    await refusedAsBuilder(issue.id, await verdict(issue.id, 1, 'pass'));
    expect(await bc(req, 'BC-1')).not.toMatchObject({ verdict: 'passing' });
  });
});

describe('c2: the independent judge on the release is the verdict that counts', () => {
  it("counts the pass of a judge run declared over the awaiting_release issue on the builder's box, the builder still live", async () => {
    const req = await agreedRequirement();
    const issue = await issueTracing(req);
    await declaredRun(issue.key, 'open', true);
    await refusedAsBuilder(issue.id, await verdict(issue.id, 1, 'pass'));
    const judge = await declaredRun(issue.key, 'awaiting_release', true);

    const res = await ok(verdict(issue.id, 1, 'pass'));

    expect(res.notCounted).toBeNull();
    expect(await recordedSession(String(res.verdictId))).toBe(judge.session);
    expect(await bc(req, 'BC-1')).toMatchObject({ verdict: 'passing' });
  });

  it('a judge declared over released work, holding no lease, names itself in run; unnamed, its call is read as the lease holder, the builder, and says so', async () => {
    const req = await agreedRequirement();
    const issue = await issueTracing(req);
    await declaredRun(issue.key, 'open', true);
    const judge = await declaredRun(issue.key, 'closed', false);

    await refusedAsBuilder(issue.id, await verdict(issue.id, 1, 'pass'));
    const named = await ok(verdict(issue.id, 1, 'pass', { run: judge.boxRunId }));

    expect(named.notCounted).toBeNull();
    expect(await recordedSession(String(named.verdictId))).toBe(judge.session);
    expect(await bc(req, 'BC-1')).toMatchObject({ verdict: 'passing' });
  });

  it("a newer builder pass does not take the judge's counting pass away", async () => {
    const req = await agreedRequirement();
    const issue = await issueTracing(req);
    const judge = await declaredRun(issue.key, 'awaiting_release', false);
    await ok(verdict(issue.id, 1, 'pass', { run: judge.boxRunId }));
    await declaredRun(issue.key, 'reopen', true);

    const [before] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM criterion_verdicts WHERE issue_id = ${issue.id}`,
    );
    const res = await verdict(issue.id, 1, 'pass');
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(codes(res)).toEqual(['VERDICT_BY_BUILDER']);
    const [after] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM criterion_verdicts WHERE issue_id = ${issue.id}`,
    );
    expect(after?.n, 'the refused pass wrote nothing beside the judge’s').toBe(before?.n);
    expect(await bc(req, 'BC-1')).toMatchObject({ verdict: 'passing' });
  });

  it('moves the landed issue to awaiting_release with no verdict on it: none is asked, the builder’s pass being refused', async () => {
    await seedProjectDocument(projectId, ownerId, { environments: {} });
    const req = await agreedRequirement();
    const issue = await issueTracing(req);
    await declaredRun(issue.key, 'open', true);
    await refusedAsBuilder(issue.id, await verdict(issue.id, 1, 'pass'));
    await withKernelMarker(db, (tx) =>
      tx.execute(sql`UPDATE issues SET merged_at = now() WHERE id = ${issue.id}`),
    );

    const moved = await api(token, 'POST', `/api/issues/${issue.id}/transition`, {
      toStatus: 'awaiting_release',
    });

    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  });
});
