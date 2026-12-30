/**
 * A verdict keeps the probe it rests on (REQ-36 BC-6, BC-13; ISS-469). A verdict on an observable
 * criterion carries a stored probe naming what it runs against the running build and the result it
 * expects, and the criteria read answers it under its criterion (criterion 1). A pass or short on an
 * observable criterion with no probe sent and none kept is refused by name, at the REST door and at
 * the comment fence alike (criterion 2). A malformed probe is refused at its path, a credential in one
 * is refused without being echoed, a code property keeps none, and a criterion no design classes
 * owes none, which its verdict's record says.
 *
 * @direct-test-of packages/core/src/issues/criteria/probes.ts
 * @direct-test-of packages/core/src/issues/criteria/verdict-record.ts
 * @direct-test-of packages/core/src/issues/criteria/routes.ts
 * @direct-test-of packages/core/src/issues/criteria/input-schemas.ts
 * @direct-test-of packages/core/src/issues/criteria/verdict-input.ts
 * @direct-test-of packages/contracts/src/issues.ts
 * @direct-test-of packages/core/src/issues/criteria/service.ts
 * @direct-test-of packages/core/src/middleware/zod-validator.ts
 * @direct-test-of packages/core/src/db/schema-issue-criteria.ts
 * @direct-test-of packages/contracts/src/criterion-probes.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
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
const GITHUB_TOKEN = `ghp_${'A1b2C3d4'.repeat(5)}`;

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

/** An in-progress issue with three criteria; `designed` classes 1 observable, 2 a code property. */
async function issueWith(designed: boolean): Promise<string> {
  seq += 1;
  const { id } = await createTestIssue(forge, adminId, seq, {
    status: 'open',
    createdAt: new Date(),
  });
  ok(
    await call('admin', 'PATCH', `/api/issues/${id}`, {
      plan: 'Build it to the catalogued pattern.',
      acceptanceCriteria:
        '1. The page shows it.\n2. The rule lives in one module.\n3. The list shows it.',
    }),
  );
  if (designed) {
    ok(
      await call('author', 'PUT', `/api/issues/${id}/design`, {
        criteria: [
          { criterion: 1, class: 'observable', pattern: 'api-route', proof: 'GET it, see it' },
          { criterion: 2, class: 'code_property', pattern: 'core-module', proof: 'review' },
          { criterion: 3, class: 'observable', pattern: 'api-route', proof: 'list it' },
        ],
        modules: ['issues'],
        contracts: [],
      }),
    );
  }
  return id;
}

const requestProbe = {
  kind: 'request',
  request: {
    method: 'GET',
    path: '/api/health',
    headers: { Accept: 'application/json' },
    as: 'anonymous',
  },
  expect: { status: 200, bodyIncludes: ['"ok":true'] },
};

const commandProbe = {
  kind: 'command',
  command: { argv: ['node', 'scripts/probe-health.mjs'], cwd: 'packages/core' },
  expect: { exitCode: 0, stdoutIncludes: ['healthy'] },
};

// these criteria are API routes, judged by request: each verdict says why it keeps no screen clip
const verdict = (issue: string, body: Doc) =>
  call('author', 'POST', `/api/issues/${issue}/verdicts`, {
    reason: 'ran it',
    identity: { kind: 'commit', sha: SHA },
    withoutClip: 'an API route: nothing on screen to record',
    ...body,
  });

const criteriaOf = async (issue: string): Promise<Doc[]> =>
  ok(await call('viewer', 'GET', `/api/issues/${issue}/criteria`)).criteria;

const stored = async (issue: string) =>
  (
    await rows<{ probes: number; verdicts: number }>(sql`
      SELECT (SELECT count(*)::int FROM criterion_probes WHERE issue_id = ${issue}) AS probes,
             (SELECT count(*)::int FROM criterion_verdicts WHERE issue_id = ${issue}) AS verdicts`)
  )[0];

const pathsOf = (res: Res): string[] =>
  (res.body.error?.refusals ?? []).map((r: Doc) => r.path as string);

/** The `probe` field of each verdict record on the issue, oldest first. */
async function probeFields(issue: string): Promise<(string | null)[]> {
  const body = ok(await call('viewer', 'GET', `/api/issues/${issue}/events`));
  const list: Doc[] = Array.isArray(body) ? body : (body.events ?? body.items ?? []);
  return list
    .filter((e) => e.kind === 'verdict')
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    .map((e) => (e.fields as Doc[]).find((f) => f.key === 'probe')?.value ?? null);
}

describe('a verdict keeps its probe, readable from the criterion (criterion 1)', () => {
  it('stores a request probe with a pass and answers it under its criterion', async () => {
    const issue = await issueWith(true);
    const res = ok(
      await verdict(issue, { criterion: 1, verdict: 'pass', probe: requestProbe }),
      201,
    );
    const probe = res.criterion.probe;
    expect(probe).toMatchObject(requestProbe);
    expect(probe.id).toMatch(/^[0-9a-f-]{36}$/);
    const [one] = await criteriaOf(issue);
    expect(one?.probe).toEqual(probe);
    expect(one?.latest.probeId).toBe(probe.id);
    expect(await probeFields(issue)).toEqual([probe.id]);
  });

  it('stores a command probe with a fail, and a later pass that sends none rests on it', async () => {
    const issue = await issueWith(true);
    const failed = ok(
      await verdict(issue, { criterion: 3, verdict: 'fail', probe: commandProbe }),
      201,
    );
    const kept = failed.criterion.probe.id;
    const passed = ok(await verdict(issue, { criterion: 3, verdict: 'pass' }), 201);
    expect(passed.criterion.probe).toMatchObject({ ...commandProbe, id: kept });
    expect(passed.criterion.latest.probeId).toBe(kept);
    expect(await stored(issue)).toEqual({ probes: 1, verdicts: 2 });
  });

  it('refuses a malformed probe at its path, writing nothing', async () => {
    const issue = await issueWith(true);
    const res = await verdict(issue, {
      criterion: 1,
      verdict: 'pass',
      probe: {
        kind: 'request',
        request: { method: 'GET', path: 'https://forge.example/api/health', as: 'anonymous' },
        expect: {},
      },
    });
    expect([res.status, [...new Set(refused(res))]]).toEqual([422, ['VERDICT_PROBE_SHAPE']]);
    expect(pathsOf(res).sort()).toEqual(['/probe/expect/status', '/probe/request/path']);
    const kinded = await verdict(issue, {
      criterion: 1,
      verdict: 'pass',
      probe: { kind: 'script', script: 'probe.sh' },
    });
    expect([kinded.status, refused(kinded)]).toEqual([422, ['VERDICT_PROBE_SHAPE']]);
    expect(pathsOf(kinded)).toEqual(['/probe/kind']);
    expect(await stored(issue)).toEqual({ probes: 0, verdicts: 0 });
  });

  it('refuses a probe holding a credential at its path, never echoing it, writing nothing', async () => {
    const issue = await issueWith(true);
    const headed = await verdict(issue, {
      criterion: 1,
      verdict: 'pass',
      probe: {
        ...requestProbe,
        request: { ...requestProbe.request, headers: { Authorization: 'Bearer abc.def.ghi1234' } },
      },
    });
    expect([headed.status, refused(headed)]).toEqual([422, ['VERDICT_PROBE_SECRET']]);
    expect(pathsOf(headed)).toEqual(['/probe/request/headers/Authorization']);
    expect(JSON.stringify(headed.body)).not.toContain('abc.def.ghi1234');
    const argued = await verdict(issue, {
      criterion: 1,
      verdict: 'pass',
      probe: {
        ...commandProbe,
        command: { argv: ['gh', 'api', GITHUB_TOKEN] },
      },
    });
    expect([argued.status, refused(argued)]).toEqual([422, ['VERDICT_PROBE_SECRET']]);
    expect(pathsOf(argued)).toEqual(['/probe/command/argv/2']);
    expect(JSON.stringify(argued.body)).not.toContain(GITHUB_TOKEN);
    expect(await stored(issue)).toEqual({ probes: 0, verdicts: 0 });
  });
});

describe('a judgement of an observable criterion cites a clip or says why not (REQ-40 BC-4)', () => {
  it('refuses a pass, a short and a fail with neither, even one with a reason: a reason never stands in', async () => {
    const issue = await issueWith(true);
    for (const word of ['pass', 'short', 'fail']) {
      const res = await verdict(issue, {
        criterion: 1,
        verdict: word,
        reason: 'opened the page and it showed the list',
        withoutClip: undefined,
        probe: requestProbe,
      });
      expect([res.status, refused(res)]).toEqual([422, ['VERDICT_CLIP_REQUIRED']]);
      expect(pathsOf(res)).toEqual(['/evidence']);
      expect(res.body.error.refusals[0].detail).toContain(
        `a \`${word}\` on it cites a screen clip`,
      );
      expect(res.body.error.refusals[0].detail).toContain('`withoutClip`');
    }
    expect(await stored(issue)).toEqual({ probes: 0, verdicts: 0 });
  });

  it('takes a judgement citing a clip stored through the attachment door, and its still beside it', async () => {
    const issue = await issueWith(true);
    const { app } = await import('../../src/index.js');
    const upload = async (name: string, type: string, bytes: Uint8Array<ArrayBuffer>) => {
      const fd = new FormData();
      fd.append('file', new File([bytes], name, { type }));
      const res = await app.fetch(
        new Request(`http://forge.test/api/issues/${issue}/attachments`, {
          method: 'POST',
          headers: { authorization: `Bearer ${tokens.author}` },
          body: fd,
        }),
      );
      expect(res.status, await res.clone().text()).toBe(201);
    };
    const clip = new Uint8Array(2048);
    clip.set([0x1a, 0x45, 0xdf, 0xa3]);
    await upload('list-390.webm', 'video/webm', clip);
    await upload(
      'list-390.png',
      'image/png',
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    // a still alone is no clip
    const still = await verdict(issue, {
      criterion: 1,
      verdict: 'pass',
      withoutClip: undefined,
      evidence: ['list-390.png'],
      probe: requestProbe,
    });
    expect(refused(still)).toEqual(['VERDICT_CLIP_REQUIRED']);
    ok(
      await verdict(issue, {
        criterion: 1,
        verdict: 'pass',
        withoutClip: undefined,
        evidence: ['list-390.webm', 'list-390.png'],
        probe: requestProbe,
      }),
      201,
    );
  });

  // adminhub-fe ISS-53, 2026-10-27: the judge cited its clip by the attachment's id, then its
  // download URL, then a full URL, and was refused VERDICT_CLIP_REQUIRED each time; the refusal
  // never said the citation is read by name, and the id is the natural reading of it
  it('takes a clip cited by its id or its download URL, on this issue only, and says so when refused', async () => {
    const issue = await issueWith(true);
    const other = await issueWith(true);
    const { app } = await import('../../src/index.js');
    const upload = async (
      on: string,
      name: string,
      type: string,
      bytes: Uint8Array<ArrayBuffer>,
    ) => {
      const fd = new FormData();
      fd.append('file', new File([bytes], name, { type }));
      const res = await app.fetch(
        new Request(`http://forge.test/api/issues/${on}/attachments`, {
          method: 'POST',
          headers: { authorization: `Bearer ${tokens.author}` },
          body: fd,
        }),
      );
      expect(res.status, await res.clone().text()).toBe(201);
      return (await res.json()) as { id: string; url: string };
    };
    const webm = new Uint8Array(2048);
    webm.set([0x1a, 0x45, 0xdf, 0xa3]);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const clip = await upload(issue, 'ac1-flow.webm', 'video/webm', webm);
    const still = await upload(issue, 'ac1-flow.png', 'image/png', png);
    const elsewhere = await upload(other, 'other.webm', 'video/webm', webm);
    const cite = (evidence: string[], word = 'pass') =>
      verdict(issue, {
        criterion: 1,
        verdict: word,
        withoutClip: undefined,
        evidence,
        probe: requestProbe,
      });

    ok(await cite([clip.id]), 201);
    ok(await cite([`/api/attachments/${clip.id}/download`], 'short'), 201);
    ok(
      await cite([
        `https://forge-dev.sidcorp.co/api/attachments/${clip.id.toUpperCase()}/download`,
      ]),
      201,
    );

    for (const cited of [
      [still.id],
      [elsewhere.id],
      [`/api/attachments/${elsewhere.id}/download`],
    ]) {
      const res = await cite(cited, 'fail');
      expect([res.status, refused(res)]).toEqual([422, ['VERDICT_CLIP_REQUIRED']]);
      expect(res.body.error.refusals[0].detail).toContain(
        'by its name, its id or its download URL (`/api/attachments/:id/download`)',
      );
    }
  });

  it('takes a skip, which judged nothing, and a code property, which no screen shows, with no clip', async () => {
    const issue = await issueWith(true);
    ok(await verdict(issue, { criterion: 1, verdict: 'skipped', withoutClip: undefined }), 201);
    ok(
      await verdict(issue, {
        criterion: 2,
        verdict: 'pass',
        judge: 'review',
        withoutClip: undefined,
      }),
      201,
    );
    expect(await stored(issue)).toEqual({ probes: 0, verdicts: 2 });
  });

  it('keeps the why of a judgement without a clip on its record, as `without-clip`', async () => {
    const issue = await issueWith(true);
    ok(await verdict(issue, { criterion: 1, verdict: 'pass', probe: requestProbe }), 201);
    const body = ok(await call('viewer', 'GET', `/api/issues/${issue}/events`));
    const list: Doc[] = Array.isArray(body) ? body : (body.events ?? body.items ?? []);
    const fields = (list.find((e) => e.kind === 'verdict')?.fields ?? []) as Doc[];
    expect(fields.find((f) => f.key === 'without-clip')?.value).toBe(
      'an API route: nothing on screen to record',
    );
  });

  it('is refused at the comment fence with only a why line, and a without-clip line passes it to the probe rule', async () => {
    const issue = await issueWith(true);
    const block = (extra: string[]) =>
      call('author', 'POST', `/api/issues/${issue}/comments`, {
        intent: 'note',
        body: [
          '```forge-record: verdict · contract 1',
          'criterion: 1',
          'verdict: pass',
          `commit: ${SHA}`,
          'evidence: judge-log.txt',
          ...extra,
          '```',
        ].join('\n'),
      });
    const bare = await block(['why: ran it from the log']);
    expect(bare.status).toBe(422);
    expect(String(bare.body.detail)).toContain('VERDICT_CLIP_REQUIRED');
    const said = await block([
      'why: ran it from the log',
      'without-clip: an API route, nothing on screen',
    ]);
    expect(String(said.body.detail)).toContain('VERDICT_PROBE_REQUIRED');
    expect(await stored(issue)).toEqual({ probes: 0, verdicts: 0 });
  });
});

describe('a pass on an observable criterion with no kept probe (criterion 2)', () => {
  it('is refused by name at the REST door, a short too, and a fail is not', async () => {
    const issue = await issueWith(true);
    for (const word of ['pass', 'short']) {
      const res = await verdict(issue, { criterion: 1, verdict: word });
      expect([res.status, refused(res)]).toEqual([422, ['VERDICT_PROBE_REQUIRED']]);
      expect(pathsOf(res)).toEqual(['/probe']);
      expect(res.body.error.refusals[0].detail).toContain('criterion 1 is observable');
    }
    ok(await verdict(issue, { criterion: 1, verdict: 'fail' }), 201);
    expect(await stored(issue)).toEqual({ probes: 0, verdicts: 1 });
  });

  it('is passed by a recorded ops reading of the build it names, kept on its record alone (ISS-2093 c12)', async () => {
    const issue = await issueWith(true);
    const said = await verdict(issue, {
      criterion: 1,
      verdict: 'pass',
      reason: 'forge-ops read the pod: Running, restarts 0',
    });
    expect(refused(said)).toEqual(['VERDICT_PROBE_REQUIRED']);
    expect(said.body.error.refusals[0].detail).toContain('kind: "ops"');
    const ops = {
      reader: 'forge-ops, qa run 7f3a',
      readAt: new Date(Date.now() - 60_000).toISOString(),
      read: 'pod',
      target: 'kubectl get pod -l app=forge-core',
      answer: 'forge-core-7d9 Running, restarts 0',
      build: SHA,
    };
    const other = await verdict(issue, {
      criterion: 1,
      verdict: 'pass',
      probe: { kind: 'ops', ops: { ...ops, build: 'd'.repeat(40) } },
    });
    expect([other.status, refused(other), pathsOf(other)]).toEqual([
      422,
      ['VERDICT_PROBE_OPS_BUILD'],
      ['/probe/ops/build'],
    ]);
    expect(await stored(issue)).toEqual({ probes: 0, verdicts: 0 });
    const passed = ok(
      await verdict(issue, { criterion: 1, verdict: 'pass', probe: { kind: 'ops', ops } }),
      201,
    );
    expect(passed.criterion.latest.verdict).toBe('pass');
    expect(passed.criterion.probe).toBeNull();
    expect(await stored(issue)).toEqual({ probes: 0, verdicts: 1 });
    const body = ok(await call('viewer', 'GET', `/api/issues/${issue}/events`));
    const list: Doc[] = Array.isArray(body) ? body : (body.events ?? body.items ?? []);
    const fields = Object.fromEntries(
      (list.find((e) => e.kind === 'verdict')?.fields as Doc[]).map((f) => [f.key, f.value]),
    );
    expect(fields).toMatchObject({
      probe: `ops reading of pod by ${ops.reader} at ${ops.readAt}`,
      'ops-reader': ops.reader,
      'ops-read-at': ops.readAt,
      'ops-read': 'pod',
      'ops-target': ops.target,
      'ops-answer': ops.answer,
      'ops-build': SHA,
    });
  });

  it('is refused by name at the comment fence', async () => {
    const issue = await issueWith(true);
    const res = await call('author', 'POST', `/api/issues/${issue}/comments`, {
      intent: 'note',
      body: [
        'Criterion 1 passed.',
        '',
        '```forge-record: verdict · contract 1',
        'criterion: 1',
        'verdict: pass',
        `commit: ${SHA}`,
        'evidence: judge-log.txt',
        'why: ran it',
        'without-clip: an API route, nothing on screen',
        '```',
      ].join('\n'),
    });
    expect(res.status).toBe(422);
    expect(String(res.body.detail)).toContain('VERDICT_PROBE_REQUIRED');
    expect(await stored(issue)).toEqual({ probes: 0, verdicts: 0 });
  });

  it('routes a code property to the review: it keeps no probe and owes none', async () => {
    const issue = await issueWith(true);
    const sent = await verdict(issue, {
      criterion: 2,
      verdict: 'pass',
      judge: 'review',
      probe: requestProbe,
    });
    expect([sent.status, refused(sent)]).toEqual([422, ['VERDICT_PROBE_CODE_PROPERTY']]);
    ok(await verdict(issue, { criterion: 2, verdict: 'pass', judge: 'review' }), 201);
    expect(await probeFields(issue)).toEqual([
      'not owed: a code property is judged against the diff',
    ]);
  });

  it('exempts a criterion no design classes, by a rule its verdict record names', async () => {
    const issue = await issueWith(false);
    const res = ok(await verdict(issue, { criterion: 1, verdict: 'pass' }), 201);
    expect(res.criterion.probe).toBeNull();
    expect(await probeFields(issue)).toEqual(['not owed: no design classes this criterion']);
  });

  it('leaves a pass recorded before the criterion was classed standing', async () => {
    const issue = await issueWith(false);
    ok(await verdict(issue, { criterion: 1, verdict: 'pass' }), 201);
    ok(
      await call('author', 'PUT', `/api/issues/${issue}/design`, {
        criteria: [
          { criterion: 1, class: 'observable', pattern: 'api-route', proof: 'GET it' },
          { criterion: 2, class: 'code_property', pattern: 'core-module', proof: 'review' },
          { criterion: 3, class: 'observable', pattern: 'api-route', proof: 'list it' },
        ],
        modules: ['issues'],
        contracts: [],
      }),
    );
    const [one] = await criteriaOf(issue);
    expect([one?.class, one?.latest.verdict, one?.probe]).toEqual(['observable', 'pass', null]);
  });
});

describe('the table', () => {
  it('refuses a verdict resting on a probe of another criterion', async () => {
    const issue = await issueWith(true);
    const kept = ok(
      await verdict(issue, { criterion: 1, verdict: 'pass', probe: requestProbe }),
      201,
    ).criterion.probe.id;
    const [criterion3] = await rows<{ id: string }>(
      sql`SELECT id FROM issue_criteria WHERE issue_id = ${issue} AND n = 3`,
    );
    const raised = await db
      .execute(sql`
        INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, author_agency, probe_id)
        VALUES (${criterion3?.id}, ${issue}, 'fail', 'agent', ${kept})`)
      .then(
        () => 'written',
        (err: Error) => String(err.cause ?? err),
      );
    expect(raised).toMatch(/CRITERION_PROBE_MISMATCH: probe .* is not kept on criterion/);
  });
});
