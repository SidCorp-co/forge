/**
 * ISS-1773, as adminhub-api's 0.38.1 hotfix met it on 2026-12-12: 0.39.0 (ISS-291) sat awaiting its
 * approval over a commit v0.38.0 already carried, and a critical cut was refused BATCH_IN_FLIGHT.
 * Planted through the app's own doors against real Postgres: a release in flight over work that is
 * not live still holds the slot (a non-critical cut is refused); a cut naming only critical issues is
 * not held by it; and a release whose roster production already carries holds nothing.
 *
 * @direct-test-of packages/core/src/release-batch/batch-slot.ts
 * @direct-test-of packages/core/src/release-batch/blockers.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { refusalsOf } from '../helpers/landed-world.js';
import { releaseWorld } from '../helpers/release-world.js';

const SHIPPED = 'a'.repeat(40);
const LANDING = 'b'.repeat(40);

let projectId: string;
let ownerId: string;
let token: string;
const fx = releaseWorld(() => ({ projectId, ownerId }));

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  token = await userToken(ownerId);
  await fx.declareProduction({ baseUrl: 'http://coolify.invalid', targets: [] });
  await fx.seedReleaseRunner();
});

const critical = (id: string) =>
  db.execute(sql`UPDATE issues SET priority = 'critical' WHERE id = ${id}`);

const cut = (issueIds: string[]) =>
  api(token, 'POST', `/api/projects/${projectId}/release-batches`, { issueIds });

const codes = async (issueIds: string[]) => {
  const res = await cut(issueIds);
  return { status: res.status, codes: refusalsOf(res.body).map((r) => r.code) };
};

/** The draft awaiting its approval has no live job: the release job that cut it is done. */
const settleJobs = () => db.execute(sql`DELETE FROM jobs WHERE type = 'release_batch'`);

/** A release that shipped at SHIPPED carrying no issue of the draft, and production's kept ancestry of LANDING. */
async function shippedAtWithKeptLanding(): Promise<void> {
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, finished_at, release_version, release_released_at, metadata)
    VALUES (${randomUUID()}, ${projectId}, 'system', 'completed', now(), now(), '0.38.0', now(),
            ${JSON.stringify({ source: 'release-batch', issueIds: [], finish: { state: 'finished', commit: SHIPPED } })}::jsonb)`);
  await db.execute(sql`
    INSERT INTO served_ancestry (project_id, served_commit, judged_commit, carried)
    VALUES (${projectId}, ${SHIPPED}, ${LANDING}, true)`);
}

describe('who holds the batch slot (ISS-1773)', () => {
  it('still refuses a non-critical cut while a release over work not yet live is in flight', async () => {
    await fx.claim([await fx.insertIssue()]);
    await settleJobs();
    expect((await codes([await fx.insertIssue()])).codes).toContain('BATCH_IN_FLIGHT');
  });

  it('lets a cut naming only critical issues through that release: the hotfix lane', async () => {
    await fx.claim([await fx.insertIssue()]);
    await settleJobs();
    const hotfix = await fx.insertIssue();
    await critical(hotfix);
    const res = await cut([hotfix]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it('keeps a release whose whole roster is critical holding the slot against another hotfix', async () => {
    const first = await fx.insertIssue();
    await critical(first);
    await fx.claim([first]);
    await settleJobs();
    const second = await fx.insertIssue();
    await critical(second);
    expect((await codes([second])).codes).toContain('BATCH_IN_FLIGHT');
  });

  it('holds nothing for a release whose roster production already carries', async () => {
    const draft = await fx.insertIssue();
    await db.execute(sql`UPDATE issues SET merged_commit_sha = ${LANDING} WHERE id = ${draft}`);
    await fx.claim([draft]);
    await settleJobs();
    const next = await fx.insertIssue();
    // nothing kept yet: the draft is not known to be live, so it holds the slot
    expect((await codes([next])).codes).toContain('BATCH_IN_FLIGHT');
    await shippedAtWithKeptLanding();
    const res = await cut([next]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });
});
