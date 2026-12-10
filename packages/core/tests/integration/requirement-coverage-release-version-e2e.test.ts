/**
 * ISS-900 (FB-479, agenfold, 2026-11-02) — a requirement on a project whose production names no
 * commit it serves counts a verdict on the release version its agent recorded. agenfold's owner rule
 * `release-is-the-agents-record` says Forge never checks or matches a commit: a release is an explicit
 * version in the record, the tag and what the app reports. So its `/healthz` reports only `version`,
 * its production declares no source probe, and coverage, which placed a verdict only under the commit
 * a source probe read, counted nothing: REQ-11 BC-1..7, judged pass on production 0.76.0, read
 * `{ judged: 0, passing: 0 }`, and the steward kept asking the master to judge them again.
 *
 * Planted here as agenfold stands: production deployed outside Forge with no source probe, a release
 * recorded by its agent at 0.76.0 closing the issue that traces the criteria, and the requirement's
 * criteria judged at the requirement on release 0.76.0. Through the app's own routes, against real
 * Postgres; nothing reads production.
 *
 * @direct-test-of packages/core/src/release-batch/released-line.ts
 * @direct-test-of packages/core/src/release-batch/version-store.ts
 * @direct-test-of packages/core/src/requirements/standing-coverage.ts
 * @direct-test-of packages/core/src/requirements/standing-facts.ts
 * @direct-test-of packages/core/src/requirements/standing-identity.ts
 * @direct-test-of packages/core/src/requirements/standing-proof.ts
 * @direct-test-of packages/core/src/requirements/standing-shipped.ts
 * @direct-test-of packages/core/src/requirements/verdict-routes.ts
 * @direct-test-of packages/core/src/requirements/verdict-rules.ts
 * @direct-test-of packages/core/src/requirements/verdicts.ts
 */

import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { api } from '../helpers/api.js';
import { bindTestRunner, classAsCodeProperty, createTestDevice } from '../helpers/factories.js';
import { agreedRequirement, traced } from '../helpers/landed-requirement.js';
import {
  BRANCH,
  C1,
  F4,
  judgedAll,
  landedIssue,
  ok,
  refusalsOf,
  seedLandedWorld,
  statusOf,
  world,
} from '../helpers/landed-world.js';
import { plantLiveBuild } from '../helpers/live-build.js';
import { seedProjectDocument } from '../helpers/release-world.js';

/**
 * A landed issue whose criteria are `code_property`: a release closes it, where a live criterion with
 * no verdict is held at `awaiting_release` (ISS-1549).
 */
async function closable(...args: Parameters<typeof landedIssue>): Promise<string> {
  const id = await landedIssue(...args);
  await classAsCodeProperty(world.projectId, world.ownerId, id);
  return id;
}

const reads = vi.hoisted(() => ({ n: 0 }));

// a coverage read that reaches for production is the defect the owner's rule forbids: each read counts
vi.mock('../../src/release-batch/verify.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/release-batch/verify.js')>()),
  readLiveState: async () => {
    reads.n += 1;
    throw new Error('a requirement coverage read asked production (readLiveState)');
  },
}));

const ACCOUNT = 'agenfold-deploy shipped tag v0.76.0 to production; /healthz reports 0.76.0.';
const CLIP = 'https://agenfold.example.test/clips/req-11.webm';
const PROBE = {
  type: 'http',
  url: 'https://agenfold.example.test/healthz',
  path: 'commit',
  identifies: 'source',
} as const;

const BCS = [
  'A member opens the workspace',
  'A workspace lists its folds',
  'An empty workspace says so',
];

/** agenfold's document: production deployed outside Forge, reporting a version and no commit. */
async function agenfold(probe = false): Promise<void> {
  await seedProjectDocument(world.projectId, world.ownerId, {
    defaultBranch: BRANCH,
    environments: {
      production: {
        tier: 'production',
        deploysFrom: BRANCH,
        deployment: { mode: 'external', target: 'agenfold-deploy' },
        ...(probe ? { verification: { runtime: [PROBE] } } : {}),
      },
    } as never,
    extra: { delivery: { verdictsRequired: false } } as never,
  });
}

const onProject = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  api(world.token, method, `/api/projects/${world.projectId}${path}`, body);

const recordRelease = async (issueIds: string[], version: string) => {
  const res = await onProject('POST', '/release-records', {
    issueIds,
    version,
    account: ACCOUNT,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect(res.body.failed).toEqual([]);
};

const judge = (req: string, criterion: string, identity: Record<string, unknown>) =>
  onProject('POST', `/requirements/${req}/verdicts`, {
    criterion,
    verdict: 'pass',
    identity,
    evidence: [CLIP],
  });

type Said = { key: string; vars?: Record<string, unknown> };
type ReleaseRead = {
  standing: {
    delivery: { criteriaCoverage: Record<string, number> };
    coverage: Array<{
      code: string;
      verdict: string;
      why: string | null;
      verdicts: Array<{ identity: string | null; notCounted: string | null; inLiveBuild: unknown }>;
      counts: { source: string; identity: string } | null;
    }>;
    waitingOn: { says: { who: Said; act: Said; rule: Said } } | null;
  };
};

const readOf = async (req: string) =>
  (await ok(onProject('GET', `/requirements/${req}`))) as unknown as ReleaseRead;

/** agenfold's REQ-11 at its first release: ISS-1 traces BC-1..3 and shipped in 0.76.0. */
async function shippedAt076(): Promise<string> {
  const req = await agreedRequirement(BCS);
  const issue = await closable(1, F4);
  await traced(req, issue, 1, { 1: 'BC-1', 2: 'BC-2', 3: 'BC-3' });
  // the issue's own passes, at a commit that is not its landing: nothing on this project places
  // them (a pass at the landing F4 counts there, ISS-957)
  await judgedAll(issue, C1);
  await recordRelease([issue], 'v0.76.0');
  expect(await statusOf(issue)).toBe('closed');
  return req;
}

let unplant: (() => void) | null = null;

beforeEach(async () => {
  await seedLandedWorld();
  reads.n = 0;
});

afterEach(() => {
  unplant?.();
  unplant = null;
});

describe('a project whose production names no commit counts verdicts on the release version (ISS-900)', () => {
  it('counts every criterion judged at the requirement on release 0.76.0, and asks for no judgement', async () => {
    await agenfold();
    const req = await shippedAt076();
    for (const bc of ['BC-1', 'BC-2', 'BC-3']) {
      const res = await judge(req, bc, { kind: 'release', version: 'v0.76.0' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      // at the identity the release judgement counts, the answer warns of nothing (ISS-1284)
      expect(res.body).toMatchObject({ counts: true, warnings: [] });
    }

    const read = await readOf(req);
    expect(read.standing.delivery.criteriaCoverage).toEqual({ criteria: 3, passing: 3, judged: 3 });
    for (const bc of read.standing.coverage) {
      expect(bc.verdict, bc.code).toBe('passing');
      expect(bc.counts).toMatchObject({ source: 'requirement', identity: 'release 0.76.0' });
      expect(bc.verdicts[0]).toMatchObject({ identity: 'release 0.76.0', notCounted: null });
    }
    // nothing re-asks: no turn names a judgement
    expect(JSON.stringify(read.standing)).not.toContain('standing.act.judge');
    expect(reads.n).toBe(0);
  });

  it('asks once for the release judgement on the issue that can carry it, never for one that cannot count', async () => {
    await agenfold();
    const req = await shippedAt076();
    // what agenfold could send before: a commit, which nothing on this project places
    const res = await judge(req, 'BC-1', { kind: 'commit', sha: F4 });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    // stored, and the answer says it counts on no release and names the one that would (ISS-1284, FB-712)
    expect(res.body).toMatchObject({
      counts: false,
      warnings: [
        {
          code: 'REQUIREMENT_VERDICT_COUNTS_ON_NO_RELEASE',
          path: '/identity',
          countsAt: { kind: 'release', version: '0.76.0' },
          detail: expect.stringContaining('counts on no release'),
        },
      ],
    });

    const read = await readOf(req);
    expect(read.standing.delivery.criteriaCoverage).toEqual({ criteria: 3, passing: 0, judged: 0 });
    const [bc1] = read.standing.coverage;
    expect(bc1?.verdicts[0]?.notCounted).toContain('judge it on release 0.76.0');
    // ISS-1 traces every BC and carries a verdict on a release (ISS-900 part 2): the judge judges there
    expect(read.standing.waitingOn?.says.act).toMatchObject({
      key: 'standing.act.judgeOnReleaseOn',
      vars: { version: '0.76.0' },
    });
    // named by title, never by key (ISS-1184): the codes and keys stay in the rule
    expect(JSON.stringify(read.standing.waitingOn?.says.act.vars)).not.toMatch(/ISS-\d|BC-\d/);
    expect(JSON.stringify(read.standing)).not.toContain('standing.act.judgeOn"');
    expect(reads.n).toBe(0);
  });

  it('keeps counting 0.76.0 under a later release, and a lower version recorded later displaces neither (ISS-907)', async () => {
    await agenfold();
    const req = await shippedAt076();
    await ok(judge(req, 'BC-1', { kind: 'release', version: '0.76.0' }));

    await recordRelease([await closable(2, F4)], '0.77.0');
    let [bc1] = (await readOf(req)).standing.coverage;
    expect(bc1?.verdict).toBe('passing');
    expect(bc1?.verdicts[0]?.identity).toBe('release 0.76.0, carried by live release 0.77.0');

    // a backfill recorded after it at a lower version: 0.77.0 stays live and still carries 0.76.0
    await recordRelease([await closable(3, F4)], '0.75.1');
    [bc1] = (await readOf(req)).standing.coverage;
    expect(bc1?.verdict).toBe('passing');
    expect(bc1?.verdicts[0]?.identity).toBe('release 0.76.0, carried by live release 0.77.0');

    // and a verdict on the backfill itself: nothing says 0.77.0 carries what was recorded after it
    await ok(judge(req, 'BC-2', { kind: 'release', version: '0.75.1' }));
    const bc2 = (await readOf(req)).standing.coverage[1];
    expect(bc2?.verdict).toBe('not_live');
    expect(bc2?.verdicts[0]?.inLiveBuild).toBe(false);
    expect(bc2?.verdicts[0]?.notCounted).toContain('live release 0.77.0; judge it again there');
  });

  it('refuses a release no record on this project shipped, by name', async () => {
    await agenfold();
    const req = await shippedAt076();
    const res = await judge(req, 'BC-1', { kind: 'release', version: '0.80.0' });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(refusalsOf(res.body)).toEqual([
      expect.objectContaining({
        code: 'REQUIREMENT_VERDICT_RELEASE_UNKNOWN',
        path: '/identity/version',
        detail: expect.stringContaining('0.76.0'),
      }),
    ]);
    const shape = await judge(req, 'BC-1', { kind: 'release', version: 'latest' });
    expect(refusalsOf(shape.body)[0]?.code).toBe('REQUIREMENT_VERDICT_RELEASE_SHAPE');
  });

  it('with no release recorded, stops asking for a judgement and says why once', async () => {
    await agenfold();
    // a runner is bound, so the wait on the master reads as the master's (FB-77)
    await bindTestRunner(world.projectId, await createTestDevice(world.ownerId));
    // a capability that shipped before Forge recorded any release: no issue, nothing recorded
    const req = await agreedRequirement(BCS.slice(0, 1));
    const refused = await judge(req, 'BC-1', { kind: 'release', version: '0.76.0' });
    expect(refusalsOf(refused.body)[0]?.code).toBe('REQUIREMENT_VERDICT_RELEASE_UNKNOWN');
    const res = await judge(req, 'BC-1', { kind: 'commit', sha: F4 });
    // no release can count it yet: the warning names none, its reason the record owed (ISS-1284)
    expect(res.body).toMatchObject({
      counts: false,
      warnings: [{ code: 'REQUIREMENT_VERDICT_COUNTS_ON_NO_RELEASE', countsAt: null }],
    });
    expect(JSON.stringify(res.body.warnings)).toContain('record the release production serves');

    const read = await readOf(req);
    expect(read.standing.coverage[0]?.verdict).toBe('not_judged');
    expect(read.standing.waitingOn?.says.who.key).toBe('standing.who.master');
    expect(read.standing.waitingOn?.says.act.key).toBe('standing.act.recordRelease');
    expect(JSON.stringify(read.standing.waitingOn?.says.rule)).toContain(
      'requirements.rule.noReleaseRecorded',
    );
    expect(JSON.stringify(read.standing)).not.toContain('standing.act.judge');
  });
});

describe('a project whose production reads the commit it serves keeps weighing by commit (ISS-900)', () => {
  it('counts a commit the live build holds, and refuses a release identity by name', async () => {
    await agenfold(true);
    // C1: a build verified after the live one, which the live build does not hold
    unplant = plantLiveBuild(F4, { [C1]: false });
    const req = await agreedRequirement(BCS.slice(0, 1));
    const refused = await judge(req, 'BC-1', { kind: 'release', version: '0.76.0' });
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(refusalsOf(refused.body)[0]).toMatchObject({
      code: 'REQUIREMENT_VERDICT_RELEASE_UNUSED',
      path: '/identity/kind',
    });

    // a commit other than the one the live build serves is stored, and warned of naming that one (ISS-1284)
    const away = await judge(req, 'BC-1', { kind: 'commit', sha: C1 });
    expect(away.status, JSON.stringify(away.body)).toBe(201);
    expect(away.body).toMatchObject({
      counts: false,
      warnings: [
        {
          code: 'REQUIREMENT_VERDICT_COUNTS_ON_NO_RELEASE',
          countsAt: { kind: 'commit', sha: F4 },
          detail: expect.stringContaining(`does not hold`),
        },
      ],
    });

    const served = await judge(req, 'BC-1', { kind: 'commit', sha: F4 });
    expect(served.body).toMatchObject({ counts: true, warnings: [] });
    const [bc1] = (await readOf(req)).standing.coverage;
    expect(bc1?.verdict).toBe('passing');
    expect(bc1?.verdicts[0]).toMatchObject({
      identity: `commit ${F4.slice(0, 12)}`,
      notCounted: null,
    });
  });
});

/** An issue criterion's pass judged on release `version`, by an agent that did not build it (epod's ISS-28). */
async function passOnRelease(issueId: string, n: number, version: string): Promise<void> {
  const [criterion] = (await db.execute(sql`
    SELECT id FROM issue_criteria WHERE issue_id = ${issueId} AND n = ${n} AND retired_at IS NULL
  `)) as unknown as Array<{ id: string }>;
  await db.execute(sql`
    INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, identity_kind,
                                    release_version, author_user_id, author_agency, judge)
    VALUES (${criterion?.id}, ${issueId}, 'pass', ${`passed on the served release ${version}`},
            'release', ${version}, ${world.ownerId}, 'agent', 'qa')
  `);
}

// ISS-1030 (FB-529, epod 2026-11-06): REQ-8's BC-1, BC-2 and BC-4 traced by ISS-28's criteria 1-3, each
// passed on release 1.46.1, the newest record, read `{ criteria: 4, passing: 1 }` and re-asked a judge.
describe('a traced issue criterion passed on the live release counts toward its requirement (ISS-1030)', () => {
  for (const shippedIn of ['1.46.0', '1.46.1'] as const) {
    it(`counts three release passes on 1.46.1 where the issue shipped in ${shippedIn}, and asks no judge`, async () => {
      await agenfold();
      const req = await agreedRequirement([...BCS, 'A folded workspace reopens where it was']);
      const issue = await closable(28, F4);
      await traced(req, issue, 28, { 1: 'BC-1', 2: 'BC-2', 3: 'BC-4' });
      if (shippedIn === '1.46.0') {
        await recordRelease([issue], '1.46.0');
        await recordRelease([await closable(29, F4)], '1.46.1');
      } else {
        await recordRelease([await closable(29, F4)], '1.46.0');
        await recordRelease([issue], '1.46.1');
      }
      for (const n of [1, 2, 3]) await passOnRelease(issue, n, '1.46.1');

      const read = await readOf(req);
      const traced3 = read.standing.coverage.filter((c) => c.code !== 'BC-3');
      expect(
        traced3.map((c) => [c.code, c.verdict, c.why]),
        JSON.stringify(read.standing.coverage),
      ).toEqual([
        ['BC-1', 'passing', null],
        ['BC-2', 'passing', null],
        ['BC-4', 'passing', null],
      ]);
      expect(read.standing.delivery.criteriaCoverage).toMatchObject({ criteria: 4, passing: 3 });
      expect(JSON.stringify(read.standing.waitingOn)).not.toContain('standing.act.judge');
    });
  }
});
