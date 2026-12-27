/**
 * Only a release moves an issue to `awaiting_release` (REQ-137 BC-2, ISS-2324).
 *
 * - a hand move there is refused by name, naming the release as the mover, and writes nothing;
 * - a release record naming landed work moves it there and closes it;
 * - a release never moves an issue whose required release note is not saved: a strict project's record
 *   is refused with the status unchanged, a refused note stores nothing, and the retry goes through;
 * - a claim with no saved note cannot move either;
 * - a blocker that landed holds its dependents no longer, though no release has moved it.
 *
 * @direct-test-of packages/core/src/issues/release-move-guard.ts
 * @direct-test-of packages/core/src/release-batch/gate-move.ts
 * @direct-test-of packages/core/src/issues/waiting-for-release.ts
 * @direct-test-of packages/core/src/issues/blocked-by.ts
 * @direct-test-of packages/core/src/issues/transition-guards.ts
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
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { declareControls } from '../helpers/project-controls.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const SHA = 'ab12'.repeat(10);
const NOTE = { section: 'Changed', title: 'Weekly totals', userFacing: 'The timesheet totals the week.' };

let projectId = '';
let ownerId = '';
let call: (who: string, method: string, path: string, body?: unknown) => Promise<Reply>;

async function project(strict: boolean): Promise<string> {
  const id = (await createTestProject(ownerId)).id;
  await seedProjectDocument(id, ownerId, {
    environments: {
      live: { tier: 'production', deployment: { mode: 'external', target: 'gwork-deploy' } },
    },
    defaultBranch: 'main',
  });
  if (strict) await declareControls(id, ownerId, { gates: { profile: 'strict' } });
  return id;
}

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = await project(false);
  call = requester(app, { owner: await userToken(ownerId) });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

let seq = 900;
async function landed(inProject = projectId): Promise<string> {
  seq += 1;
  const id = randomUUID();
  await rows(sql`
    INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id, merged_at, merged_commit_sha)
    VALUES (${id}, ${inProject}, ${seq}, ${`landed work ${seq}`}, 'in_progress', ${ownerId}, now(), ${SHA})`);
  await rows(sql`
    INSERT INTO issue_criteria (issue_id, n, statement, position)
    VALUES (${id}, 1, 'the timesheet totals the week', 0)`);
  await classAsCodeProperty(inProject, ownerId, id);
  return id;
}

const statusOf = async (id: string) =>
  (await rows<{ status: string }>(sql`SELECT status FROM issues WHERE id = ${id}`))[0]?.status;

const movesOf = async (id: string) =>
  (
    await rows<{ from_status: string; to_status: string }>(sql`
      SELECT from_status, to_status FROM kernel_transitions
       WHERE entity = 'issue' AND entity_id = ${id} ORDER BY created_at, id`)
  ).map((m) => `${m.from_status}>${m.to_status}`);

const record = (issueIds: string[], version: string, inProject = projectId) =>
  call('owner', 'POST', `/api/projects/${inProject}/release-records`, {
    issueIds,
    version,
    account: 'deployed by gwork-deploy and read live',
  });

describe('only a release moves an issue to awaiting_release', () => {
  it('refuses a hand move by name and writes nothing', async () => {
    const id = await landed();
    const res = await call('owner', 'POST', `/api/issues/${id}/transition`, {
      toStatus: 'awaiting_release',
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.json)).toContain('AWAITING_RELEASE_BY_RELEASE_ONLY');
    expect(JSON.stringify(res.json)).toContain('release-records');
    expect(await statusOf(id)).toBe('in_progress');
  });

  it('a release record moves landed work there and closes it', async () => {
    const id = await landed();
    expect((await record([id], 'v1.0.0')).status).toBe(201);
    expect(await movesOf(id)).toEqual([
      'in_progress>awaiting_release',
      'awaiting_release>closed',
    ]);
  });

  it('never moves before the required note is saved, and the corrected retry goes through', async () => {
    const strict = await project(true);
    const id = await landed(strict);
    const bare = await record([id], 'v2.0.0', strict);
    expect(JSON.stringify(bare.json)).toContain('RELEASE_RECORD_MISSING');
    const bad = await call('owner', 'PATCH', `/api/issues/${id}`, {
      releaseNotes: { userFacing: 'no section' },
    });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(await statusOf(id)).toBe('in_progress');
    expect(await movesOf(id)).toEqual([]);
    ok(await call('owner', 'PATCH', `/api/issues/${id}`, { releaseNotes: NOTE }));
    expect(await statusOf(id)).toBe('in_progress');
    expect((await record([id], 'v2.0.1', strict)).status).toBe(201);
    expect(await movesOf(id)).toEqual([
      'in_progress>awaiting_release',
      'awaiting_release>closed',
    ]);
  });

  it('a release that claimed an issue holding no note cannot move it', async () => {
    const id = await landed();
    const runId = randomUUID();
    await rows(sql`
      INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, created_at)
      VALUES (${runId}, ${projectId}, 'system', 'running', now(), now())`);
    await rows(sql`UPDATE issues SET release_batch_run_id = ${runId} WHERE id = ${id}`);
    const { moveClaimedToGate } = await import('../../src/release-batch/gate-move.js');
    await expect(
      moveClaimedToGate([{ id, status: 'in_progress' }], runId, ownerId),
    ).rejects.toThrow('AWAITING_RELEASE_NOTE_MISSING');
    expect(await statusOf(id)).toBe('in_progress');
  });

  it('a landed blocker holds its dependent no longer', async () => {
    const blocker = await landed();
    const { blockerUnsettledSql } = await import('../../src/issues/blocked-by.js');
    const [row] = await rows<{ held: boolean }>(
      sql`SELECT ${blockerUnsettledSql(sql`i`)} AS held FROM issues i WHERE i.id = ${blocker}`,
    );
    expect(row?.held).toBe(false);
  });
});
