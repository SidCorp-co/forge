/**
 * ISS-2093 c12: a recorded forge-ops reading of pod state or a log line passes an observable
 * criterion. A pass citing the reading in words only is refused VERDICT_PROBE_REQUIRED, naming the
 * ops reading to declare; a reading of another build is refused VERDICT_PROBE_OPS_BUILD; one of the
 * verdict's own build is taken, kept on the verdict's record (who, when, what, the answer, the
 * build) and never as a kept probe.
 *
 * @direct-test-of packages/core/src/issues/criteria/probes.ts
 * @direct-test-of packages/core/src/issues/criteria/probe-rules.ts
 * @direct-test-of packages/core/src/issues/criteria/verdict-record.ts
 * @direct-test-of packages/contracts/src/criterion-probes.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { THIS_REPOSITORY } from '../../src/lib/this-repository.js';
import { userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestIssue,
  createTestModule,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import {
  callerFor,
  ok,
  projectBuiltFrom,
  type Res,
  refusalCodes as refused,
} from '../helpers/pattern-world.js';

const tokens = { admin: '', author: '', viewer: '' };
const call = callerFor(tokens);
let adminId = '';
let forge = '';
let seq = 0;

const SHA = 'c'.repeat(40);

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const admin = await createTestUser({ verified: true });
  const author = await createTestUser({ kind: 'agent' });
  const viewer = await createTestUser({ verified: true });
  adminId = admin.id;
  forge = await projectBuiltFrom(admin.id, THIS_REPOSITORY);
  await createTestModule(forge, 'issues');
  await addProjectMember(forge, admin.id, 'admin');
  await addProjectMember(forge, author.id, 'member');
  await addProjectMember(forge, viewer.id, 'viewer');
  tokens.admin = await userToken(admin.id);
  tokens.author = await userToken(author.id);
  tokens.viewer = await userToken(viewer.id);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

/** An in-progress issue whose one criterion its design classes observable. */
async function observableIssue(): Promise<string> {
  seq += 1;
  const { id } = await createTestIssue(forge, adminId, seq, {
    status: 'open',
    createdAt: new Date(),
  });
  ok(
    await call('admin', 'PATCH', `/api/issues/${id}`, {
      plan: 'Build it to the catalogued pattern.',
      acceptanceCriteria: '1. The pod stays up.',
    }),
  );
  ok(
    await call('author', 'PUT', `/api/issues/${id}/design`, {
      criteria: [
        { criterion: 1, class: 'observable', pattern: 'api-route', proof: 'read the pod' },
      ],
      modules: ['issues'],
      contracts: [],
    }),
  );
  return id;
}

const verdict = (issue: string, body: Doc) =>
  call('author', 'POST', `/api/issues/${issue}/verdicts`, {
    criterion: 1,
    verdict: 'pass',
    reason: 'forge-ops read the pod: Running, restarts 0',
    identity: { kind: 'commit', sha: SHA },
    withoutClip: 'a pod reading: nothing on screen to record',
    ...body,
  });

const pathsOf = (res: Res): string[] =>
  (res.body.error?.refusals ?? []).map((r: Doc) => r.path as string);

const stored = async (issue: string) =>
  (
    await rows<{ probes: number; verdicts: number }>(sql`
      SELECT (SELECT count(*)::int FROM criterion_probes WHERE issue_id = ${issue}) AS probes,
             (SELECT count(*)::int FROM criterion_verdicts WHERE issue_id = ${issue}) AS verdicts`)
  )[0];

async function verdictFields(issue: string): Promise<Record<string, string>> {
  const body = ok(await call('viewer', 'GET', `/api/issues/${issue}/events?kind=verdict`));
  const [event] = (body.items ?? []) as Doc[];
  return Object.fromEntries(((event?.fields ?? []) as Doc[]).map((f) => [f.key, f.value]));
}

describe('an ops reading passes an observable criterion (ISS-2093 c12)', () => {
  it('refuses the reading told in words, naming the ops reading to declare', async () => {
    const issue = await observableIssue();
    const said = await verdict(issue, {});
    expect([said.status, refused(said)]).toEqual([422, ['VERDICT_PROBE_REQUIRED']]);
    expect(said.body.error.refusals[0].detail).toContain('kind: "ops"');
  });

  it('refuses a reading of another build, and takes one of the verdict’s build onto its record', async () => {
    const issue = await observableIssue();
    const ops = {
      reader: 'forge-ops, qa run 7f3a',
      readAt: new Date(Date.now() - 60_000).toISOString(),
      read: 'pod',
      target: 'kubectl get pod -l app=forge-core',
      answer: 'forge-core-7d9 Running, restarts 0',
      build: SHA,
    };
    const other = await verdict(issue, {
      probe: { kind: 'ops', ops: { ...ops, build: 'd'.repeat(40) } },
    });
    expect([other.status, refused(other), pathsOf(other)]).toEqual([
      422,
      ['VERDICT_PROBE_OPS_BUILD'],
      ['/probe/ops/build'],
    ]);
    expect(await stored(issue)).toEqual({ probes: 0, verdicts: 0 });

    const passed = ok(await verdict(issue, { probe: { kind: 'ops', ops } }), 201);
    expect([passed.criterion.latest.verdict, passed.criterion.probe]).toEqual(['pass', null]);
    expect(await stored(issue)).toEqual({ probes: 0, verdicts: 1 });
    expect(await verdictFields(issue)).toMatchObject({
      probe: `ops reading of pod by ${ops.reader} at ${ops.readAt}`,
      'ops-reader': ops.reader,
      'ops-read-at': ops.readAt,
      'ops-read': 'pod',
      'ops-target': ops.target,
      'ops-answer': ops.answer,
      'ops-build': SHA,
    });
  });
});
