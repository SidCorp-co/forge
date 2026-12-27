/**
 * ISS-1671 / ISS-1594 (REQ-119): a shipped release's roster corrected in one audited call, and a cut
 * refused over a tagged head names that call where every issue it names already landed at or before
 * the head. Against real Postgres, through the app's own routes.
 *
 * @direct-test-of packages/core/src/release-batch/roster-correction.ts
 * @direct-test-of packages/core/src/release-batch/head-already-tagged.ts
 * @direct-test-of packages/core/src/release-batch/version-routes.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { type ProductionHead, productionHead } from '../../src/release-batch/sweep-head.js';
import { api, patToken, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';
import { A, C1, C2, markTrailWorld } from '../helpers/mark-trail-world.js';
import { declareControls } from '../helpers/project-controls.js';
import { releaseWorld, seedProductionDeployTrigger, stubProbe } from '../helpers/release-world.js';
import { placedMasterToken } from '../helpers/support-master.js';

const planted = vi.hoisted(() => ({ calls: 0 }));

// Every commit is in every release: were Forge to ask, it would close the issue into the first.
vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
  resolveSourceHost: async () => ({
    host: 'gitlab.com',
    provider: 'gitlab',
    fullName: 'acme/app',
    compare: async () => {
      planted.calls += 1;
      return 'ahead';
    },
    branchHead: async () => C2,
    readRange: async () => {
      planted.calls += 1;
      return { ok: true, complete: true, commits: [] };
    },
  }),
}));

let projectId: string;
let ownerId: string;
let token: string;
const fx = releaseWorld(() => ({ projectId, ownerId }));
const { claim } = markTrailWorld();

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
  planted.calls = 0;
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
  await fx.declareProduction({ baseUrl: 'http://coolify.invalid', targets: [] });
  await seedProductionDeployTrigger(projectId, ownerId, 'on-land');
  stubProbe({});
});

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
let prod: ProductionHead;

/** A release that shipped, cut `cutAgo` minutes ago, verified serving `commit` and tagged on it. */
async function shipped(version: string, commit: string, cutAgo: number): Promise<string> {
  const id = randomUUID();
  const at = minutesAgo(cutAgo);
  const meta = {
    source: 'release-batch',
    finish: { requestId: randomUUID(), state: 'finished', commit, version: 1 },
    tag: {
      state: 'tagged',
      name: `v${version}`,
      commit,
      created: true,
      on: null,
      code: null,
      reason: null,
      at,
    },
  };
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, created_at, release_version,
                               release_released_at, metadata)
    VALUES (${id}, ${projectId}, 'system', 'completed', ${at}::timestamptz, ${at}::timestamptz,
            ${version}, ${at}::timestamptz, ${JSON.stringify(meta)}::jsonb)
  `);
  return id;
}

async function markedLate(landedAgo: number): Promise<string> {
  const id = await fx.judgedRow(A, minutesAgo(landedAgo));
  await claim(id, A);
  return id;
}

const statusOf = async (id: string) =>
  (await rows<{ status: string }>(sql`SELECT status FROM issues WHERE id = ${id}`))[0]?.status;

const correct = (version: string, body: Record<string, unknown>) =>
  api(token, 'POST', `/api/projects/${projectId}/releases/${version}/roster-corrections`, body);

describe('a shipped release roster is corrected in one call', () => {
  beforeEach(async () => {
    await fx.seedReleaseRunner();
    prod = { branch: 'main', sha: C1 };
    vi.spyOn(productionHead, 'read').mockImplementation(async () => prod);
  });

  it('closes each omitted issue into the release, naming who and why, and refuses one it cannot place', async () => {
    await shipped('0.4.0-dev.1', C1, 60);
    const id = await markedLate(120);
    const stranger = randomUUID();

    const r = await correct('0.4.0-dev.1', {
      issueIds: [id, stranger],
      reason: 'the roster was cut before these were marked merged',
      evidence: 'git merge-base --is-ancestor A C1: yes',
    });

    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const body = r.body as { settled: string[]; refused: Array<{ issueId: string; code: string }> };
    expect(body.settled).toEqual([id]);
    expect(body.refused.map((x) => x.issueId)).toEqual([stranger]);
    expect(await statusOf(id)).toBe('closed');
    const notice = await rows<{ body: string }>(
      sql`SELECT body FROM comments WHERE issue_id = ${id} ORDER BY created_at DESC LIMIT 1`,
    );
    expect(notice[0]?.body).toContain('the roster was cut before');
    expect(notice[0]?.body).toContain(ownerId);
  });

  it('is refused by name on a malformed body', async () => {
    await shipped('0.4.0-dev.1', C1, 60);
    const r = await correct('0.4.0-dev.1', { issueIds: [] });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain('RELEASE_ROSTER_CORRECTION_SHAPE');
  });
});

describe('a cut over a tagged head', () => {
  beforeEach(async () => {
    await fx.seedReleaseRunner();
    prod = { branch: 'main', sha: C1 };
    vi.spyOn(productionHead, 'read').mockImplementation(async () => prod);
  });

  it('names the roster correction, not more work, where every issue it names is already live', async () => {
    await shipped('0.4.0-dev.1', C1, 60);
    const id = await fx.insertIssue();
    await db.execute(
      sql`UPDATE issues SET merged_at = ${minutesAgo(120)}::timestamptz WHERE id = ${id}`,
    );
    const r = await api(token, 'POST', `/api/projects/${projectId}/release-batches`, {
      issueIds: [id],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    const refusal = JSON.stringify(r.body);
    expect(refusal).toContain('RELEASE_HEAD_ALREADY_TAGGED');
    expect(refusal).toContain('roster-corrections');
    expect(refusal).toContain('landing more work would not change that');
  });

  it('still advises landing work where an issue it names is not already live', async () => {
    await shipped('0.4.0-dev.1', C1, 60);
    const id = await fx.insertIssue();
    const r = await api(token, 'POST', `/api/projects/${projectId}/release-batches`, {
      issueIds: [id],
    });
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toContain('land the work this roster waits on');
  });
});

describe("the project's master settles a release roster (ISS-1681, FB-997)", () => {
  let master: string;
  let member: string;
  beforeEach(async () => {
    await fx.seedReleaseRunner();
    prod = { branch: 'main', sha: C1 };
    vi.spyOn(productionHead, 'read').mockImplementation(async () => prod);
    const masterId = (await createTestUser({ kind: 'agent' })).id;
    await addProjectMember(projectId, masterId, 'member');
    master = await placedMasterToken(masterId, projectId);
    const memberId = (await createTestUser({ verified: true })).id;
    await addProjectMember(projectId, memberId, 'member');
    member = await userToken(memberId);
  });

  const as = (t: string, v: string, body: Record<string, unknown>) =>
    api(t, 'POST', `/api/projects/${projectId}/releases/${v}/roster-corrections`, body);
  const body = (id: string) => ({
    issueIds: [id],
    reason: 'the roster was cut before this was marked merged',
    evidence: 'git merge-base --is-ancestor A C1: yes',
  });
  const repair = (t: string) =>
    api(t, 'POST', `/api/projects/${projectId}/releases/0.4.0-dev.1/repair`, {
      outcome: 'shipped',
      reason: 'x',
      evidence: 'y',
    });

  it('takes the correction from the master, a member and agent holding no project.admin', async () => {
    await shipped('0.4.0-dev.1', C1, 60);
    const id = await markedLate(120);
    const r = await as(master, '0.4.0-dev.1', body(id));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((r.body as { settled: string[] }).settled).toEqual([id]);
  });

  it('refuses a person holding the same role, by name', async () => {
    await shipped('0.4.0-dev.1', C1, 60);
    const r = await as(member, '0.4.0-dev.1', body(await markedLate(120)));
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).toContain('project.admin');
  });

  it('refuses the master on a strict project, which asked for control', async () => {
    await shipped('0.4.0-dev.1', C1, 60);
    const id = await markedLate(120);
    await declareControls(projectId, ownerId, { gates: { profile: 'strict' } });
    const r = await as(master, '0.4.0-dev.1', body(id));
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).toContain('strict');
  });

  it('lets the master reach the repair of a shipped release, and refuses a member', async () => {
    await shipped('0.4.0-dev.1', C1, 60);
    expect((await repair(master)).status).not.toBe(403);
    expect((await repair(member)).status).toBe(403);
  });
});
