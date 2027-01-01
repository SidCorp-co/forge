// @direct-test-of packages/core/src/release-batch/release-held-facts.ts
// ISS-1645: a draft whose cut the door refuses RELEASE_HEAD_ALREADY_TAGGED names no master cut on any
// read, not only the project's own release page: the cross-project list and the master's owed acts
// read the same held head, from Forge's own rows and batched statements, never the source host (ISS-774,
// owner 2026-10-29). Only the cut door, a write, asks the host.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { releaseActsOwed } from '../../src/release-batch/master-owed-acts.js';
import { listReleases } from '../../src/release-batch/release-list-read.js';
import { type ProductionHead, productionHead } from '../../src/release-batch/sweep-head.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser, truncateAll } from '../helpers/factories.js';
import { declareProductionDocument, releaseWorld } from '../helpers/release-world.js';

const TAGGED = 'b0'.repeat(20);
const MOVED = 'c1'.repeat(20);
let projectId: string;
let ownerId: string;
let token: string;
let head: ProductionHead;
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
  token = await userToken(ownerId);
  await fx.seedReleaseRunner();
  const bindingId = await fx.declareProduction({}, 'none');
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
    VALUES (gen_random_uuid(), ${projectId}, 'system', 'completed', now() - interval '2 days', '0.0.9', now() - interval '2 days', ${JSON.stringify(meta)}::jsonb)`);
  head = { branch: 'main', sha: TAGGED };
  vi.spyOn(productionHead, 'read').mockImplementation(async () => head);
});

const draftOf = async () =>
  (await listReleases(projectId, null)).releases.find((r) => r.state === 'draft');

describe('a draft behind an already-tagged head', () => {
  it('names no cut on the cross-project list and owes the master no act', async () => {
    const issueId = await fx.insertIssue();
    const draft = await draftOf();
    expect(JSON.stringify(draft?.waitingOn)).not.toContain('standing.act.cut');
    expect(JSON.stringify(draft?.waitingOn)).toContain('shipped-in-records');
    expect(await releaseActsOwed(projectId)).toEqual([]);
    expect(productionHead.read, 'a read asked the source host').not.toHaveBeenCalled();
    const cut = await api(token, 'POST', `/api/projects/${projectId}/release-batches`, {
      issueIds: [issueId],
    });
    expect(cut.status).toBe(409);
    expect(JSON.stringify(cut.body)).toContain('RELEASE_HEAD_ALREADY_TAGGED');
  });

  it('names the master cut again once the head moves past the tag', async () => {
    const issueId = await fx.insertIssue();
    // the head moved: a landing marked after the release was cut names a commit the tag does not hold
    await db.execute(sql`UPDATE issues SET merged_commit_sha = ${MOVED} WHERE id = ${issueId}`);
    expect(JSON.stringify((await draftOf())?.waitingOn)).toContain('standing.act.cut');
    expect((await releaseActsOwed(projectId)).map((a) => a.key)).toContain('standing.act.cut');
    expect(productionHead.read, 'a read asked the source host').not.toHaveBeenCalled();
  });

  it('reads no held head once its issue is recorded shipped in that release (ISS-2279 c29)', async () => {
    const issueId = await fx.judgedRow(TAGGED, new Date(Date.now() - 3 * 86_400_000).toISOString());
    const recorded = await api(token, 'POST', `/api/projects/${projectId}/shipped-in-records`, {
      issueId,
      version: '0.0.9',
      evidence: 'git tag --contains: v0.0.9',
    });
    expect(recorded.status, JSON.stringify(recorded.body)).toBe(201);
    const draft = await draftOf();
    expect(JSON.stringify(draft?.waitingOn ?? null)).not.toContain('releases.rule.headHeld');
    expect(draft?.issueCount ?? 0).toBe(0);
  });

  it.each([
    ['landed before the held release', 'releases.rule.headHeld'],
    ['landed after it', 'releases.rule.headHeldLate'],
  ])(
    'asks no record already made, once its open issue %s is recorded shipped in no release (ISS-2279 c29)',
    async (when, asked) => {
      const issueId = await fx.insertIssue();
      if (when === 'landed before the held release') {
        await db.execute(
          sql`UPDATE issues SET merged_at = now() - interval '3 days' WHERE id = ${issueId}`,
        );
      }
      expect(JSON.stringify((await draftOf())?.waitingOn)).toContain(`"${asked}"`);
      const recorded = await api(token, 'POST', `/api/projects/${projectId}/shipped-in-records`, {
        issueId,
        version: null,
        evidence: 'a docs-only change: no build carries it',
      });
      expect(recorded.status, JSON.stringify(recorded.body)).toBe(201);
      const said = JSON.stringify((await draftOf())?.waitingOn);
      expect(said).not.toContain(`"${asked}"`);
      expect(said).not.toContain('shipped-in-records');
      expect(said).toContain('releases.rule.headHeldRecorded');
      expect(await releaseActsOwed(projectId)).toEqual([]);
    },
  );
});
