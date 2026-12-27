/**
 * ISS-2093 c7: a shipped release's note of one issue is corrected by a project admin, and the change
 * records who, why and what it said before. A member below admin, a release not shipped and an issue
 * the release does not carry are each refused by name with nothing written.
 *
 * @direct-test-of packages/core/src/release-batch/notes-correction.ts
 * @direct-test-of packages/core/src/issues/release-notes-correction.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';

const OLD = { section: 'Changed', userFacing: 'Orders list the store.' };
const NEW = {
  section: 'Fixed',
  title: 'Orders name their store',
  userFacing: 'Orders list the store that sold them.',
};

let admin = { id: '', token: '' };
let member = '';
let projectId = '';
let carried = '';
let other = '';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const owner = await createTestUser({ verified: true });
  admin = { id: owner.id, token: await userToken(owner.id) };
  projectId = (await createTestProject(owner.id)).id;
  const plain = await createTestUser({ verified: true });
  await addProjectMember(projectId, plain.id, 'member');
  member = await userToken(plain.id);
  const at = new Date().toISOString();
  const issue = async (seq: number) =>
    (
      await createTestIssue(projectId, owner.id, seq, {
        status: 'closed',
        createdAt: new Date(),
        mergedAt: new Date(),
      })
    ).id;
  carried = await issue(1);
  other = await issue(2);
  await rows(
    sql`UPDATE issues SET release_notes = ${JSON.stringify(OLD)}::jsonb WHERE id IN (${carried}, ${other})`,
  );
  await rows(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, finished_at, release_version, release_released_at, metadata)
    VALUES (${randomUUID()}, ${projectId}, 'system', 'completed', ${at}, ${at}, '1.0.0', ${at},
            ${JSON.stringify({ source: 'release-batch', issueIds: [carried] })}::jsonb)`);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const correct = (token: string, version: string, issueId: string) =>
  api(token, 'POST', `/api/projects/${projectId}/releases/${version}/note-corrections`, {
    issueId,
    releaseNotes: NEW,
    reason: 'the note named the wrong change',
  });

const noteOf = async (id: string) =>
  (await rows<{ n: unknown }>(sql`SELECT release_notes AS n FROM issues WHERE id = ${id}`))[0]?.n;

describe("ISS-2093 c7 a shipped release's note is corrected", () => {
  it('refuses by name, writing nothing', async () => {
    const byMember = await correct(member, '1.0.0', carried);
    expect(byMember.status).toBe(403);
    const unshipped = await correct(admin.token, '2.0.0', carried);
    expect(JSON.stringify(unshipped.body)).toContain('RELEASE_NOTE_NOT_SHIPPED');
    const foreign = await correct(admin.token, '1.0.0', other);
    expect(JSON.stringify(foreign.body)).toContain('RELEASE_NOTE_ISSUE_NOT_CARRIED');
    expect(await noteOf(carried)).toEqual(OLD);
    expect(await noteOf(other)).toEqual(OLD);
  });

  it('replaces the note and records who, why and what it said', async () => {
    const res = await correct(admin.token, '1.0.0', carried);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await noteOf(carried)).toMatchObject(NEW);
    const [run] = await rows<{ c: unknown[] }>(sql`
      SELECT metadata -> 'noteCorrections' AS c FROM pipeline_runs
       WHERE project_id = ${projectId} AND release_version = '1.0.0'`);
    expect(run?.c).toMatchObject([
      {
        issueId: carried,
        by: admin.id,
        reason: 'the note named the wrong change',
        was: OLD,
        now: NEW,
      },
    ]);
  });
});
