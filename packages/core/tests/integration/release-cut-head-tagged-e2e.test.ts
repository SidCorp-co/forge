/**
 * ISS-1616: a cut whose head production builds is already tagged by the release before it started a
 * run that could ship nothing, and only the job's own range report said so. The door refuses it by
 * name before any run exists, naming the tag that holds the head.
 *
 * Planted through the app's own route against real Postgres: a shipped release holding a tag on
 * the commit the head door reports. The cut is refused RELEASE_HEAD_ALREADY_TAGGED naming the tag,
 * leaving no run and no claim; a head past the tag cuts; a head nobody could read cuts, since the run's
 * range report reads it again.
 *
 * @direct-test-of packages/core/src/release-batch/head-already-tagged.ts
 * @direct-test-of packages/core/src/release-batch/create.ts
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { type ProductionHead, productionHead } from '../../src/release-batch/sweep-head.js';
import { api, userToken } from '../helpers/api.js';
import { createTestProject, createTestUser, rows, truncateAll } from '../helpers/factories.js';
import { declareProductionDocument, releaseWorld } from '../helpers/release-world.js';

const TAGGED = 'b0'.repeat(20);
const PAST = 'a1'.repeat(20);

let projectId: string;
let ownerId: string;
let token: string;
let head: ProductionHead;
let bindingId: string;
const fx = releaseWorld(() => ({ projectId, ownerId }));

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
  await fx.seedReleaseRunner();
  bindingId = await fx.declareProduction({}, 'none');
  await declareProductionDocument({ projectId, ownerId, bindingId, probes: 'none' });
  const meta = {
    source: 'release-batch',
    finish: { requestId: 'r', state: 'finished', commit: TAGGED, version: 1 },
    tag: {
      state: 'tagged',
      name: 'v0.0.9',
      commit: TAGGED,
      created: true,
      on: null,
      code: null,
      reason: null,
      at: '2026-12-05T00:00:00.000Z',
    },
  };
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, release_version, release_released_at, metadata)
    VALUES (gen_random_uuid(), ${projectId}, 'system', 'completed', now() - interval '2 days', '0.0.9', now() - interval '2 days',
            ${JSON.stringify(meta)}::jsonb)
  `);
  head = { branch: 'main', sha: TAGGED };
  vi.spyOn(productionHead, 'read').mockImplementation(async () => head);
});

const cut = async () => {
  const id = await fx.insertIssue();
  return api(token, 'POST', `/api/projects/${projectId}/release-batches`, { issueIds: [id] });
};

const batchRuns = async () =>
  (
    await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pipeline_runs WHERE project_id = ${projectId} AND metadata ->> 'source' = 'release-batch'`,
    )
  )[0]?.n;

describe('the cut door refuses a head the previous release already tagged (ISS-1616)', () => {
  it('refuses by name, naming the tag, before any run starts', async () => {
    const r = await cut();

    expect(r.status, JSON.stringify(r.body)).toBe(409);
    const refusal = JSON.stringify(r.body);
    expect(refusal).toContain('RELEASE_HEAD_ALREADY_TAGGED');
    expect(refusal).toContain('v0.0.9');
    // ISS-1673: the way out for roster issues the previous release already shipped
    expect(refusal).toContain('shipped-in-records');
    expect(refusal).toContain('version: \\"0.0.9\\"');
    expect(await batchRuns()).toBe(1);
  });

  // ISS-1629: the release MR merged first, so production serves the merge commit the previous release
  // shipped (its finish commit), which is past the commit its tag names. A cut then claimed the named
  // issues into a new draft and said nothing, leaving the shipped release with an empty roster.
  it('refuses by name a head the previous release already shipped, naming the way on (merge first, cut after)', async () => {
    await db.execute(
      sql`UPDATE pipeline_runs SET metadata = jsonb_set(metadata, '{finish,commit}', ${JSON.stringify(PAST)}::jsonb) WHERE project_id = ${projectId}`,
    );
    head = { branch: 'main', sha: PAST };
    const r = await cut();

    expect(r.status, JSON.stringify(r.body)).toBe(409);
    const refusal = JSON.stringify(r.body);
    expect(refusal).toContain('RELEASE_HEAD_ALREADY_SHIPPED');
    expect(refusal).toContain('0.0.9');
    expect(refusal).toContain('shipped-in-records');
    expect(await batchRuns()).toBe(1);
  });

  it('cuts where the head is past the tag', async () => {
    head = { branch: 'main', sha: PAST };
    const r = await cut();
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  });

  it('cuts where nobody could read the head: the range report reads it again', async () => {
    head = { why: 'no box holding a checkout is connected' };
    const r = await cut();
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  });
});

// ISS-1808: a project whose release promotes landing into production (work lands on `main`, the
// release run merges it into `live`) leaves `live` on the last release's tag until the next release
// promotes into it, so the cut reads the landing branch it would carry, never `live`.
describe('where the release promotes landing into production, the cut reads the landing branch (ISS-1808)', () => {
  let heads: Record<string, string>;
  beforeEach(async () => {
    await declareProductionDocument({
      projectId,
      ownerId,
      bindingId,
      probes: 'none',
      deploysFrom: 'live',
    });
    heads = { live: TAGGED, main: PAST };
    vi.spyOn(productionHead, 'read').mockImplementation(async (_id, which) => {
      const branch = which === 'landing' ? 'main' : 'live';
      return { branch, sha: heads[branch] as string };
    });
  });

  it('cuts while the landing branch holds work past the tag, though production sits on it', async () => {
    const r = await cut();
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  });

  it('still refuses by name, naming the landing branch it read, when landing sits on the tag too', async () => {
    heads.main = TAGGED;
    const r = await cut();
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    const refusal = JSON.stringify(r.body);
    expect(refusal).toContain('RELEASE_HEAD_ALREADY_TAGGED');
    expect(refusal).toContain('v0.0.9');
    expect(refusal).toContain('landing branch `main`');
    expect(refusal).not.toContain('`live`, is already');
  });

  it('a project without a promotion still reads the production branch', async () => {
    await declareProductionDocument({ projectId, ownerId, bindingId, probes: 'none' });
    const asked: string[] = [];
    vi.spyOn(productionHead, 'read').mockImplementation(async (_id, which) => {
      asked.push(which ?? 'production');
      return { branch: 'main', sha: TAGGED };
    });
    const r = await cut();
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(asked).toEqual(['production']);
  });
});
