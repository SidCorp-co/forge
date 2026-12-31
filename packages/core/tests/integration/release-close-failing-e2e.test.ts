/**
 * A release closes what it claimed only where no live criterion fails this round (ISS-1397). Planted
 * from FB-806: adminhub-api's release record 0.31.0 closed all four issues it carried, ISS-256 among
 * them with criterion 3's newest verdict a fail, asking no `unmet` and refusing nothing.
 *
 * - a release record over such an issue leaves it at `awaiting_release`, named in the record's
 *   `failed` with the criterion and the way on, while the rest of its roster closes;
 * - a finished batch closes through the same move, and leaves it the same way;
 * - an issue open, passing or failed before its reopen closes, with no verdict written (ISS-2093).
 *
 * @direct-test-of packages/core/src/issues/criteria/close-verdicts.ts
 * @direct-test-of packages/core/src/issues/release-close-failing.ts
 * @direct-test-of packages/core/src/issues/close-in-scope.ts
 * @direct-test-of packages/core/src/release-batch/recorded.ts
 * @direct-test-of packages/core/src/release-batch/close-roster.ts
 * @direct-test-of packages/core/src/release-batch/close-reason.ts
 * @direct-test-of packages/core/src/issues/release-close-unbuilt.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { userToken } from '../helpers/api.js';
import {
  closeWorld,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  classAsCodeProperty,
  completeIssueReadyRecord,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const LIVE = {
  live: {
    tier: 'production' as const,
    deployment: { mode: 'external' as const, target: 'adminhub-deploy' },
  },
};
const SHA = 'cd34'.repeat(10);
const NOTE = JSON.stringify({
  section: 'Changed',
  title: 'Orders list the store',
  userFacing: 'Orders now list the store they came from.',
});

let projectId = '';
let ownerId = '';
let call: (who: string, method: string, path: string, body?: unknown) => Promise<Reply>;

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await seedProjectDocument(projectId, ownerId, { environments: LIVE, defaultBranch: 'main' });
  call = requester(app, { owner: await userToken(ownerId) });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

let seq = 250;
/** An issue landed at `awaiting_release`; `addedAfter` criteria came after its landing, never built. */
async function landed(criteria: string[], addedAfter: string[] = []): Promise<string> {
  seq += 1;
  const id = randomUUID();
  await rows(sql`
    INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id, merged_at, merged_commit_sha, release_notes)
    VALUES (${id}, ${projectId}, ${seq}, ${`adminhub work ${seq}`}, 'awaiting_release', ${ownerId}, now(), ${SHA}, ${NOTE}::jsonb)`);
  for (const [i, statement] of [...criteria, ...addedAfter].entries()) {
    const shift = i < criteria.length ? sql`- interval '1 hour'` : sql`+ interval '1 hour'`;
    await rows(sql`
      INSERT INTO issue_criteria (issue_id, n, statement, position, created_at)
      SELECT ${id}, ${i + 1}, ${statement}, ${i}, merged_at ${shift} FROM issues WHERE id = ${id}`);
  }
  await classAsCodeProperty(projectId, ownerId, id);
  return id;
}

async function claimedByRun(issueIds: string[], version: string, subjects: string[] = []) {
  const runId = randomUUID();
  const commits = subjects.map((subject, i) => ({
    sha: `${i}`.padStart(40, 'e'),
    subject,
    paths: [],
  }));
  await rows(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, release_version, metadata)
    VALUES (${runId}, ${projectId}, 'system', 'running', now(), ${version},
            ${JSON.stringify({ source: 'release-batch', issueIds, range: { state: 'read', commits } })}::jsonb)`);
  for (const id of issueIds) {
    await rows(sql`UPDATE issues SET release_batch_run_id = ${runId} WHERE id = ${id}`);
  }
  return runId;
}

const keyOf = async (id: string) =>
  `ISS-${(await rows<{ iss_seq: number }>(sql`SELECT iss_seq FROM issues WHERE id = ${id}`))[0]?.iss_seq}`;

const closeReasonOf = async (id: string) =>
  (
    await rows<{ reason: string | null }>(sql`
      SELECT reason FROM kernel_transitions
       WHERE entity = 'issue' AND entity_id = ${id} AND to_status = 'closed'
       ORDER BY created_at DESC LIMIT 1`)
  )[0]?.reason ?? null;

async function judged(issueId: string, n: number, verdict: 'pass' | 'fail'): Promise<void> {
  await rows(sql`
    INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency, identity_kind, commit_sha)
    SELECT id, issue_id, ${verdict}, ${`${verdict} on the build`}, 'agent', 'commit', ${SHA}
      FROM issue_criteria WHERE issue_id = ${issueId} AND n = ${n} AND retired_at IS NULL`);
}

const statusOf = async (id: string) =>
  (await rows<{ status: string }>(sql`SELECT status FROM issues WHERE id = ${id}`))[0]?.status;

const recordRelease = async (issueIds: string[], version: string) =>
  ok(
    await call('owner', 'POST', `/api/projects/${projectId}/release-records`, {
      issueIds,
      version,
      account: `adminhub-api ${version} deployed by its own pipeline; read live at /health.`,
    }),
    201,
  ) as {
    closed: string[];
    failed: Array<{ id: string; reason: string }>;
    notJudged: Array<{ id: string; key: string; criteria: number[] }>;
  };

describe('a release closes no issue over a failing criterion (ISS-1397)', () => {
  it('leaves an issue whose criterion fails at awaiting_release, named in the record with the way on', async () => {
    const failing = await landed(['orders list the store', 'orders sort by store', 'it pages']);
    await judged(failing, 1, 'pass');
    await judged(failing, 2, 'fail');
    const met = await landed(['stores list their orders']);

    const r = await recordRelease([failing, met], '0.31.0');

    expect(r.closed).toEqual([met]);
    expect(r.failed.map((f) => f.id)).toEqual([failing]);
    const reason = r.failed[0]?.reason ?? '';
    expect(reason).toContain("criterion 2's newest verdict is a fail");
    expect(reason).not.toContain('criterion 1');
    expect(reason).toContain('waits at `awaiting_release`');
    expect(reason).toContain('`unmet`');
    expect(reason).toContain('judge it again to a pass');
    expect(await statusOf(failing)).toBe('awaiting_release');
    expect(await statusOf(met)).toBe('closed');
  });

  it('leaves it the same way when a finished batch closes its roster', async () => {
    const failing = await landed(['orders list the store', 'orders sort by store']);
    await judged(failing, 2, 'fail');
    const runId = randomUUID();
    await rows(sql`
      INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, release_version, metadata)
      VALUES (${runId}, ${projectId}, 'system', 'running', now(), '0.32.0',
              ${JSON.stringify({ source: 'release-batch', issueIds: [failing] })}::jsonb)`);
    await rows(sql`UPDATE issues SET release_batch_run_id = ${runId} WHERE id = ${failing}`);
    const { closeRoster } = await import('../../src/release-batch/close-roster.js');
    const { accountActor } = await import('../../src/issues/index.js');

    const batch = await closeRoster(
      [{ id: failing, status: 'awaiting_release', reopenCount: 0, projectId }],
      runId,
      await accountActor(ownerId),
      undefined,
    );

    expect(batch.closed).toEqual([]);
    expect(batch.failed[0]?.reason).toContain("criterion 2's newest verdict is a fail");
    expect(await statusOf(failing)).toBe('awaiting_release');
  });

  it('still closes an issue whose criteria are open, passing, or failed before its latest reopen', async () => {
    const id = await landed(['orders list the store', 'orders sort by store', 'it pages']);
    await judged(id, 1, 'pass');
    await judged(id, 3, 'fail');
    // the reopen rejected the build criterion 3 failed on: the fix ships to be judged anew
    await rows(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source, created_at)
      VALUES ('issue', ${id}, 'awaiting_release', 'reopen', 'system', 'agent', 'fixture', clock_timestamp())`);
    ok(
      await call('owner', 'POST', `/api/issues/${id}/merge`, { target: 'main', criteria: [2, 3] }),
      200,
    );

    const r = await recordRelease([id], '0.33.0');

    expect(r).toMatchObject({ closed: [id], failed: [] });
    expect(await statusOf(id)).toBe('closed');
  });
});

describe('a release record writes no verdict no judge read (ISS-2093)', () => {
  const verdictsOn = (id: string) =>
    rows<{ verdict: string }>(sql`SELECT verdict FROM criterion_verdicts WHERE issue_id = ${id}`);

  it('closes an issue with no verdict leaving its criteria unjudged, names them, and takes a skip after', async () => {
    const unjudged = await landed([]);
    await completeIssueReadyRecord(projectId, ownerId, unjudged, seq);
    await rows(sql`
      UPDATE issue_criteria SET created_at = created_at - interval '1 hour' WHERE issue_id = ${unjudged}`);
    const partly = await landed(['orders list the store', 'orders sort by store']);
    await judged(partly, 1, 'pass');

    const r = await recordRelease([unjudged, partly], '0.7.0');

    expect(r.closed.sort()).toEqual([unjudged, partly].sort());
    expect(await verdictsOn(unjudged)).toEqual([]);
    expect(r.notJudged.map((n) => [n.id, n.criteria]).sort()).toEqual(
      [
        [unjudged, [1]],
        [partly, [2]],
      ].sort(),
    );
    expect(r.notJudged.every((n) => /^ISS-\d+$/.test(n.key))).toBe(true);
    const skip = await call('owner', 'POST', `/api/issues/${unjudged}/verdicts`, {
      criterion: 1,
      verdict: 'skipped',
      reason: 'No route on the release build: the credential lapsed.',
      identity: { kind: 'commit', sha: SHA },
      evidence: [],
    });
    expect(skip.status, JSON.stringify(skip.json)).toBe(201);
  });

  it('names nothing for an issue whose criteria all passed', async () => {
    const met = await landed(['stores list their orders']);
    await judged(met, 1, 'pass');

    const r = await recordRelease([met], '0.7.1');

    expect(r).toMatchObject({ closed: [met], failed: [], notJudged: [] });
  });
});

describe('a release closes no issue over a criterion nobody built (ISS-2383)', () => {
  it('holds an issue marked at one round whose later criterion no landing claims, and closes the built one unjudged', async () => {
    const umbrella = await landed(['orders list the store'], ['orders sort by store']);
    const built = await landed(['stores list their orders']);

    const r = await recordRelease([umbrella, built], '0.40.0');

    expect(r.closed).toEqual([built]);
    expect(r.failed.map((f) => f.id)).toEqual([umbrella]);
    const reason = r.failed[0]?.reason ?? '';
    expect(reason).toContain('criterion 2 has no verdict and no landing claims it');
    expect(reason).not.toContain('criterion 1');
    expect(reason).toContain('waits at `awaiting_release`');
    expect(reason).toContain('`unmet`');
    expect(reason).toContain('mark that landing');
    expect(await statusOf(umbrella)).toBe('awaiting_release');
    expect(await statusOf(built)).toBe('closed');
    expect(await closeReasonOf(built)).toContain('Went out unjudged: c1');
  });

  it('closes it once a later round is marked by a mark from before marks named criteria, which claims every criterion live at it', async () => {
    const umbrella = await landed(['orders list the store'], ['orders sort by store']);
    await rows(sql`
      INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload, created_at)
      VALUES (${umbrella}, 'user', ${ownerId}, 'agent', 'issue.mergeMarked',
              ${JSON.stringify({ commit: SHA, stamped: false })}::jsonb, now() + interval '2 hours')`);

    const r = await recordRelease([umbrella], '0.41.0');

    expect(r).toMatchObject({ closed: [umbrella], failed: [] });
    expect(await closeReasonOf(umbrella)).toContain('Went out unjudged: c1-2');
  });

  it("closes it where a commit on the finished batch's range names the criterion, and names the code apart", async () => {
    const named = await landed(['orders list the store'], ['orders sort by store', 'it pages']);
    const other = await landed(['orders list the store'], ['orders sort by store']);
    const key = await keyOf(named);
    const runId = await claimedByRun([named, other], '0.42.0', [
      `fix(orders): orders sort by store (${key} c2, c3)`,
      `fix(orders): a neighbour (${key}0 c2)`,
    ]);
    const { closeRoster } = await import('../../src/release-batch/close-roster.js');
    const { accountActor } = await import('../../src/issues/index.js');

    const batch = await closeRoster(
      [
        { id: named, status: 'awaiting_release', reopenCount: 0, projectId },
        { id: other, status: 'awaiting_release', reopenCount: 0, projectId },
      ],
      runId,
      await accountActor(ownerId),
      undefined,
    );

    expect(batch.closed).toEqual([named]);
    expect(batch.failed).toMatchObject([{ id: other, code: 'CLOSE_CRITERION_UNBUILT' }]);
    expect(await statusOf(other)).toBe('awaiting_release');
    expect(await closeReasonOf(named)).toBe(
      'Went out unjudged: c1-3, built by its landing and judged after the ship.',
    );
  });
});

describe('a landing claims only the criteria its mark names (ISS-2383)', () => {
  const mark = (id: string, body: Record<string, unknown>) =>
    call('owner', 'POST', `/api/issues/${id}/merge`, { target: 'main', ...body });
  const markRecords = async (id: string) =>
    (
      await rows<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM activity_log WHERE issue_id = ${id} AND action = 'issue.mergeMarked'`)
    )[0]?.n;

  it('holds an issue marked once naming criterion 1 and not 2, and closes one whose mark named both', async () => {
    const half = await landed(['orders list the store', 'orders sort by store']);
    const whole = await landed(['orders list the store', 'orders sort by store']);
    const marked = ok(await mark(half, { criteria: [1] }), 200) as {
      said: { criteria?: number[] };
      claims: { named: number[]; unclaimed: number[]; say: string | null };
    };
    ok(await mark(whole, { criteria: [2, 1, 2] }), 200);

    const r = await recordRelease([half, whole], '0.43.0');

    expect(r.closed).toEqual([whole]);
    expect(marked.said.criteria).toEqual([1]);
    expect(marked.claims).toMatchObject({ named: [1], unclaimed: [2] });
    expect(marked.claims.say).toContain('`criteria`');
    expect(r.failed.map((f) => f.id)).toEqual([half]);
    const reason = r.failed[0]?.reason ?? '';
    expect(reason).toContain('criterion 2 has no verdict and no landing claims it');
    expect(reason).not.toContain('criterion 1');
    expect(reason).toContain('`unmet`');
    expect(reason).toContain('{"criteria":[2]}');
    expect(await statusOf(half)).toBe('awaiting_release');
    expect(await closeReasonOf(whole)).toContain('Went out unjudged: c1-2');
  });

  it('sid-sso 0.39.2: a mark naming no criteria says which go unclaimed and the call that claims them, and a re-mark adds them (ISS-2403)', async () => {
    const id = await landed(['orders list the store', 'orders sort by store']);
    const silent = ok(await mark(id, { commit: SHA }), 200) as {
      claims: { unclaimed: number[]; say: string };
    };
    expect(silent.claims.unclaimed).toEqual([1, 2]);
    expect(silent.claims.say).toContain(`POST /api/issues/${id}/merge`);
    expect(silent.claims.say).toContain('"criteria":[1,2]');

    const again = ok(await mark(id, { commit: SHA, criteria: [1, 2] }), 200) as {
      claims: { unclaimed: number[] };
    };
    expect(again.claims.unclaimed).toEqual([]);
    expect((await recordRelease([id], '0.45.0')).closed).toEqual([id]);
  });

  it('refuses a criterion the issue does not hold by name, writing nothing, and criteria on an unmark', async () => {
    const id = await landed(['orders list the store', 'orders sort by store']);
    await rows(sql`UPDATE issue_criteria SET retired_at = now() WHERE issue_id = ${id} AND n = 2`);

    for (const criteria of [[3], [1, 2]]) {
      const res = await mark(id, { criteria });
      expect(res.status, JSON.stringify(res.json)).toBe(422);
      expect(JSON.stringify(res.json)).toContain('MARK_CRITERION_UNKNOWN');
      expect(JSON.stringify(res.json)).toContain(`no live criterion c${criteria.at(-1)}`);
    }
    expect((await mark(id, { criteria: [0] })).status).toBe(400);
    expect(await markRecords(id)).toBe(0);
    const unmark = await call('owner', 'DELETE', `/api/issues/${id}/merge`, {
      reason: 'wrong round',
      criteria: [1],
    });
    expect(JSON.stringify(unmark.json)).toContain('UNMARK_TAKES_NO_CRITERIA');
  });

  it('reads a mark naming none as claiming none, and a mark from before as withdrawn by a later reopen', async () => {
    const none = await landed(['orders list the store']);
    ok(await mark(none, {}), 200);
    const reopened = await landed(['orders list the store']);
    await rows(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source, created_at)
      VALUES ('issue', ${reopened}, 'closed', 'reopen', 'system', 'agent', 'fixture', clock_timestamp())`);

    const r = await recordRelease([none, reopened], '0.44.0');

    expect(r.closed).toEqual([]);
    expect(r.failed.map((f) => f.id).sort()).toEqual([none, reopened].sort());
  });
});

describe('which criteria a subject names (ISS-2383)', () => {
  it('reads the key with its criteria, folded runs and lists, never a longer key', async () => {
    const { criteriaNamedIn } = await import('../../src/issues/release-close-unbuilt.js');
    const subjects = [
      'feat(x): a thing (ISS-12 c3 c4)',
      'fix(y): another (ISS-12 c6-8, ISS-9 c1)',
      'fix(z): not ours (ISS-123 c40) (ISS-12)',
      'chore: c50 ISS-12c51',
    ];
    expect([...criteriaNamedIn(subjects, 'ISS-12')].sort((a, b) => a - b)).toEqual([3, 4, 6, 7, 8]);
  });
});
