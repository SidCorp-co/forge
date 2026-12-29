/**
 * ISS-962 (agenfold, 2026-11-04): the 0.123.0 batch (roster ISS-127, ISS-128, ISS-142) reported
 * a939c3f as the head it cut, and Forge owed v0.123.0 there. a939c3f is ISS-144's landing, and ISS-144
 * was held for the 0.124.0 draft: production ran it while its record claimed 0.124.0, and nothing said.
 *
 * Planted through the app's own routes against real Postgres: a two-issue roster, and a third gate
 * issue landed after it on the same branch and held out of the roster; the run reports the third's
 * landing as its head. The report is refused by name before any tag is owed. A head at the roster's
 * own top commit is unaffected, a gate issue landed on a branch the head does not descend from is not
 * named, and one whose ancestry nobody reads is kept on the range as unchecked and named where it is
 * read. The repository's history is planted as the ancestry reader answers it.
 *
 * @direct-test-of packages/core/src/release-batch/range-outside.ts
 * @direct-test-of packages/core/src/release-batch/shipped-range.ts
 * @direct-test-of packages/core/src/release-batch/range-kept.ts
 * @direct-test-of packages/core/src/release-batch/queries.ts
 * @direct-test-of packages/core/src/release-batch/cut-range.ts
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { keptRangesOf } from '../../src/release-batch/shipped-range.js';
import { api, userToken } from '../helpers/api.js';
import { createTestProject, createTestUser, rows, truncateAll } from '../helpers/factories.js';
import { declareProductionDocument, releaseWorld } from '../helpers/release-world.js';

/** The commit the release before this one served: the range's base. */
const BASE = 'b0'.repeat(20);
/** The roster's two landings, then ISS-144's after them on the same branch, as a939c3f was. */
const R1 = 'a1'.repeat(20);
const R2 = 'a2'.repeat(20);
const LATER = 'a939c3f0'.repeat(5);
/** A landing on a branch off the base that none of the above descends from, and one above it. */
const SIDE = 'c5'.repeat(20);
const SIDE2 = 'c6'.repeat(20);

/** What each commit holds, itself included: base <- R1 <- R2 <- LATER, and base <- SIDE <- SIDE2. */
const HOLDS: Record<string, readonly string[]> = {
  [BASE]: [BASE],
  [R1]: [BASE, R1],
  [R2]: [BASE, R1, R2],
  [LATER]: [BASE, R1, R2, LATER],
  [SIDE]: [BASE, SIDE],
  [SIDE2]: [BASE, SIDE, SIDE2],
};

const ancestry = vi.hoisted(() => ({ silent: null as string | null }));

vi.mock('../../src/release-batch/ancestry-source.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/release-batch/ancestry-source.js')>()),
  ancestrySourceFor: async () => ({
    kind: 'box',
    why: 'the planted box',
    reader: {
      async ask(pairs: readonly { commit: string; release: string }[]) {
        if (ancestry.silent) return { silent: ancestry.silent };
        return new Map(
          pairs.map((p) => [
            `${p.commit}@${p.release}`,
            HOLDS[p.release] ? HOLDS[p.release]?.includes(p.commit) : { unread: 'no such commit' },
          ]),
        );
      },
      witness: () => ({ via: 'source-host' }),
    },
  }),
}));

let projectId: string;
let ownerId: string;
let token: string;
const fx = releaseWorld(() => ({ projectId, ownerId }));

beforeEach(async () => {
  ancestry.silent = null;
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
  await fx.seedReleaseRunner();
  const bindingId = await fx.declareProduction({}, 'none');
  await declareProductionDocument({ projectId, ownerId, bindingId, probes: 'none' });
  // the release before this one, which served the base
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, release_version, release_released_at, metadata)
    VALUES (gen_random_uuid(), ${projectId}, 'system', 'completed', now() - interval '2 days', '0.0.9', now() - interval '2 days',
            ${JSON.stringify({ source: 'release-batch', finish: { requestId: 'r', state: 'finished', commit: BASE, version: 1 } })}::jsonb)
  `);
});

const call = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  api(token, method, `/api/projects/${projectId}${path}`, body);

/** A gate issue landed at `commit`, `minutesAgo` minutes ago. */
async function landed(commit: string, minutesAgo: number): Promise<string> {
  const id = await fx.insertIssue();
  await db.execute(sql`
    UPDATE issues SET merged_commit_sha = ${commit}, merged_at = now() - make_interval(mins => ${minutesAgo})
     WHERE id = ${id}
  `);
  return id;
}

async function keyOf(id: string): Promise<string> {
  const [row] = await rows<{ seq: number }>(
    sql`SELECT iss_seq AS seq FROM issues WHERE id = ${id}`,
  );
  return `ISS-${row?.seq}`;
}

/** The roster R1, R2 cut as a release batch, and the gate issue landed after it held out of it. */
async function world() {
  const roster = [await landed(R1, 30), await landed(R2, 20)];
  const later = await landed(LATER, 10);
  const r = await call('POST', '/release-batches', { issueIds: roster });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { runId: String(r.body.runId), roster, later };
}

const report = (runId: string, head: string, extra: Record<string, unknown> = {}) =>
  call('POST', `/release-batches/${runId}/range`, {
    base: BASE,
    head,
    changes: [],
    files: [],
    ...extra,
  });

async function runMetadata(runId: string) {
  const [row] = await rows<{ tag: unknown; range: unknown }>(sql`
    SELECT metadata -> 'tagOwed' AS tag, metadata -> 'range' AS range FROM pipeline_runs WHERE id = ${runId}
  `);
  return row;
}

describe('a head carrying a gate issue outside the roster is refused by name before its tag (ISS-962)', () => {
  it('refuses the report naming the later issue and its landing, keeping nothing and owing no tag', async () => {
    const w = await world();

    const r = await report(w.runId, LATER);

    expect(r.status, JSON.stringify(r.body)).toBe(409);
    const refusal = JSON.stringify(r.body);
    expect(refusal).toContain('RELEASE_RANGE_OUTSIDE_ROSTER');
    expect(refusal).toContain(`${await keyOf(w.later)} (landed at a939c3f)`);
    expect(refusal).toContain('do not deploy');
    for (const id of w.roster) expect(refusal).not.toContain(`${await keyOf(id)} (landed`);
    expect(await runMetadata(w.runId)).toEqual({ tag: null, range: null });
  });

  it('keeps a head at the roster own top commit, with the tag owed there and nothing unchecked', async () => {
    const w = await world();

    // each commit with its subject and files: what an issue landed over several commits changed (ISS-1259)
    const commits = [
      { sha: R1, subject: 'feat(a): one (ISS-1)', paths: ['packages/contracts/src/support.ts'] },
      { sha: R2, subject: 'fix(b): two (ISS-1)', paths: ['packages/core/src/x.ts'] },
    ];
    const r = await report(w.runId, R2, { commits });

    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ state: 'read', head: R2, unchecked: [] });
    const kept = await runMetadata(w.runId);
    expect(kept?.tag).toMatchObject({ commit: R2, from: 'range' });
    expect((await keptRangesOf([w.runId])).get(w.runId)).toMatchObject({ head: R2, commits });
    const batch = await call('GET', `/release-batches/${w.runId}`);
    expect(batch.body.rangeUnchecked).toEqual([]);
  });

  it('never names a gate issue landed on a branch the head does not descend from', async () => {
    const w = await world();
    await landed(SIDE, 5);

    const r = await report(w.runId, R2);

    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.unchecked).toEqual([]);
  });

  it('keeps a gate issue nobody could place as unchecked, named with why on the batch read', async () => {
    const w = await world();
    ancestry.silent = 'no box holding the checkout answered';
    const unmarked = await fx.insertIssue();

    const r = await report(w.runId, R2);

    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const unchecked = [
      { issueKey: await keyOf(unmarked), commit: null, why: 'its merge names no commit' },
      {
        issueKey: await keyOf(w.later),
        commit: LATER,
        why: 'nobody read its ancestry: no box holding the checkout answered',
      },
    ];
    expect(r.body.unchecked).toEqual(unchecked);
    const batch = await call('GET', `/release-batches/${w.runId}`);
    expect(batch.body.rangeUnchecked).toEqual(unchecked);
  });

  it('refuses the later landing as head even where nothing else is read: the head is that landing', async () => {
    const w = await world();
    ancestry.silent = 'no box holding the checkout answered';

    const r = await report(w.runId, LATER);

    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(JSON.stringify(r.body)).toContain(`${await keyOf(w.later)} (landed at a939c3f)`);
  });
});

const batchRuns = async () =>
  (
    await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pipeline_runs WHERE project_id = ${projectId} AND metadata ->> 'source' = 'release-batch'`,
    )
  )[0]?.n;

describe('the cut refuses a roster leaving out a gate landing beneath one of its landings (ISS-2368)', () => {
  it('refuses at the cut, before any run or claim, naming the left-out issue, its landing and the roster carrying it', async () => {
    const parent = await landed(R1, 30);
    const child = await landed(R2, 20);

    const r = await call('POST', '/release-batches', { issueIds: [child] });

    expect(r.status, JSON.stringify(r.body)).toBe(409);
    const refusal = JSON.stringify(r.body);
    expect(refusal).toContain('RELEASE_CUT_LEAVES_OUT_LANDED');
    expect(refusal).toContain(`${await keyOf(parent)} (landed at a1a1a1a)`);
    expect(refusal).toContain(`${await keyOf(child)}'s landing (a2a2a2a)`);
    expect(refusal).toContain(`issueIds [${await keyOf(child)}, ${await keyOf(parent)}]`);
    expect(await batchRuns()).toBe(1);
    expect((await fx.stored(child)).claim).toBeNull();
    expect((await fx.stored(parent)).claim).toBeNull();
  });

  it('refuses a roster leaving out the middle of three landings in a line whose top merge was recorded first', async () => {
    const top = await landed(LATER, 30);
    const middle = await landed(R2, 20);
    const bottom = await landed(R1, 10);

    const r = await call('POST', '/release-batches', { issueIds: [bottom, top] });

    expect(r.status, JSON.stringify(r.body)).toBe(409);
    const refusal = JSON.stringify(r.body);
    expect(refusal).toContain('RELEASE_CUT_LEAVES_OUT_LANDED');
    expect(refusal).toContain(`${await keyOf(middle)} (landed at a2a2a2a)`);
    expect(refusal).toContain(`${await keyOf(top)}'s landing (a939c3f)`);
    expect(refusal).toContain(
      `issueIds [${await keyOf(bottom)}, ${await keyOf(top)}, ${await keyOf(middle)}]`,
    );
    expect(await batchRuns()).toBe(1);
  });

  it('refuses a landing left out beneath a listed landing no other listed landing is under', async () => {
    const sideParent = await landed(SIDE, 40);
    const sideTop = await landed(SIDE2, 30);
    const roster = [await landed(R1, 20), await landed(R2, 10)];

    const r = await call('POST', '/release-batches', { issueIds: [...roster, sideTop] });

    expect(r.status, JSON.stringify(r.body)).toBe(409);
    const refusal = JSON.stringify(r.body);
    expect(refusal).toContain('RELEASE_CUT_LEAVES_OUT_LANDED');
    expect(refusal).toContain(`${await keyOf(sideParent)} (landed at c5c5c5c)`);
    expect(refusal).toContain(`${await keyOf(sideTop)}'s landing (c6c6c6c)`);
    expect(refusal).not.toContain(`${await keyOf(roster[1] ?? '')}'s landing`);
    expect(await batchRuns()).toBe(1);
  });

  it('cuts a roster naming every landing beneath its newest, with nothing left unchecked', async () => {
    const roster = [await landed(R1, 30), await landed(R2, 20)];
    await landed(SIDE, 5);

    const r = await call('POST', '/release-batches', { issueIds: roster });

    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.rangeUnchecked).toBeUndefined();
  });

  it('cuts a roster whose only left-out landing sits above it, not beneath', async () => {
    const parent = await landed(R1, 30);
    await landed(R2, 20);

    const r = await call('POST', '/release-batches', { issueIds: [parent] });

    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.rangeUnchecked).toBeUndefined();
  });

  it('answers that the range could not be checked where the only roster landing names no commit', async () => {
    await landed(R1, 30);
    const bare = await fx.insertIssue();

    const r = await call('POST', '/release-batches', { issueIds: [bare] });

    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const { says, issues } = r.body.rangeUnchecked as { says: string; issues: unknown[] };
    expect(says).toContain(
      `could not check whether its roster carries every landing beneath ${await keyOf(bare)}'s`,
    );
    expect(issues).toHaveLength(1);
  });

  it('answers that the range could not be checked where nobody reads the ancestry', async () => {
    const parent = await landed(R1, 30);
    const child = await landed(R2, 20);
    ancestry.silent = 'no box holding the checkout answered';

    const r = await call('POST', '/release-batches', { issueIds: [child] });

    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.rangeUnchecked).toMatchObject({
      issues: [
        {
          issueKey: await keyOf(parent),
          commit: R1,
          why: 'nobody read its ancestry: no box holding the checkout answered',
        },
      ],
    });
  });
});
