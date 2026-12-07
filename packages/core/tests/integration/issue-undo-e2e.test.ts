/**
 * ISS-1653 root cause 1: a wrongful close goes back to `awaiting_release`, and a wrongful reopen
 * back to `closed`, by the undo act of the holder or an admin, with the merge mark and the release
 * notes kept and nothing a builder could take left behind.
 *
 * Planted from ISS-1536: closed by a shipped-in record with a criterion unjudged, then reopened,
 * which dispatched a builder for an issue with nothing to build.
 *
 * @direct-test-of packages/core/src/issues/undo-routes.ts
 * @direct-test-of packages/core/src/issues/transition-guards.ts
 * @direct-test-of packages/core/src/issues/apply-transition.ts
 * @direct-test-of packages/core/src/issues/undo-guard.ts
 * @direct-test-of packages/core/src/issues/step-after.ts
 */

import { TAKEABLE_STATUSES } from '@forge/contracts/issue-machine';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, settleOutbox, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
  seedIssueStatus,
  truncateAll,
} from '../helpers/factories.js';

const SHA = '3333333333333333333333333333333333333333';
const NOTES = { text: 'Planted note.' };
const MERGED_AT = '2026-12-06T21:00:00Z';

let projectId: string;
let adminToken: string;
let memberToken: string;
let ownerId: string;

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await settleOutbox();
  await truncateAll();
  const owner = await createTestUser({ verified: true });
  const member = await createTestUser({ verified: true });
  projectId = (await createTestProject(owner.id)).id;
  await addProjectMember(projectId, member.id, 'member');
  adminToken = await userToken(owner.id);
  memberToken = await userToken(member.id);
  ownerId = owner.id;
});
/** A landed issue at `status`, its merge mark and release notes written as a close leaves them. */
async function landed(status: string): Promise<string> {
  const { id } = await createTestIssue(projectId, ownerId, 1, {
    status: 'open',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    mergedAt: new Date(MERGED_AT),
  });
  await rows(
    sql`UPDATE issues SET merged_commit_sha = ${SHA}, release_notes = ${JSON.stringify(NOTES)}::jsonb WHERE id = ${id}`,
  );
  await seedIssueStatus(id, status);
  return id;
}

async function stored(id: string) {
  const [row] = await rows<{
    status: string;
    merged_at: string | Date | null;
    merged_commit_sha: string | null;
    release_notes: unknown;
  }>(sql`SELECT status, merged_at, merged_commit_sha, release_notes FROM issues WHERE id = ${id}`);
  return row;
}

const undo = (token: string, id: string, body: unknown) =>
  api(token, 'POST', `/api/issues/${id}/undo`, body);

const intact = (row: Awaited<ReturnType<typeof stored>>) => {
  expect(row?.merged_commit_sha).toBe(SHA);
  expect(new Date(String(row?.merged_at)).toISOString()).toBe('2026-12-06T21:00:00.000Z');
  expect(row?.release_notes).toEqual(NOTES);
};

describe('the undo of a wrongful close', () => {
  it('returns a closed issue to awaiting_release, mark and notes kept, nothing takeable', async () => {
    const id = await landed('closed');
    const res = await undo(adminToken, id, {
      act: 'close',
      reason: 'criterion 6 was never judged',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const row = await stored(id);
    expect(row?.status).toBe('awaiting_release');
    expect(TAKEABLE_STATUSES).not.toContain(row?.status);
    intact(row);
  });

  it('refuses a caller who is neither the holder nor an admin, by name', async () => {
    const id = await landed('closed');
    const res = await undo(memberToken, id, { act: 'close', reason: 'not mine to undo' });
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain('NOT_THE_HOLDER');
    expect((await stored(id))?.status).toBe('closed');
  });

  it('refuses an issue at any other status by name', async () => {
    const id = await landed('awaiting_release');
    const res = await undo(adminToken, id, { act: 'close', reason: 'it is not closed' });
    expect(JSON.stringify(res.body)).toContain('UNDO_NOT_APPLICABLE');
    expect((await stored(id))?.status).toBe('awaiting_release');
  });

  it('is not a move the transition door takes', async () => {
    const id = await landed('closed');
    const res = await api(adminToken, 'POST', `/api/issues/${id}/transition`, {
      toStatus: 'awaiting_release',
      reason: 'straight through the transition door',
    });
    expect(JSON.stringify(res.body)).toContain('UNDO_ONLY_BY_ACT');
    expect((await stored(id))?.status).toBe('closed');
  });
});

describe('the undo of a wrongful reopen', () => {
  it('returns a reopened issue to closed, mark and notes kept, nothing takeable', async () => {
    const id = await landed('closed');
    const reopened = await api(adminToken, 'POST', `/api/issues/${id}/transition`, {
      toStatus: 'reopen',
      reason: 'reopened in error',
    });
    expect(reopened.status, JSON.stringify(reopened.body)).toBeLessThan(300);
    expect((await stored(id))?.status).toBe('reopen');

    const res = await undo(adminToken, id, { act: 'reopen', reason: 'nothing to build' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const row = await stored(id);
    expect(row?.status).toBe('closed');
    expect(TAKEABLE_STATUSES).not.toContain(row?.status);
    intact(row);
  });

  it('refuses a caller who is neither the holder nor an admin, by name', async () => {
    const id = await landed('closed');
    await api(adminToken, 'POST', `/api/issues/${id}/transition`, {
      toStatus: 'reopen',
      reason: 'reopened in error',
    });
    const res = await undo(memberToken, id, { act: 'reopen', reason: 'not mine to undo' });
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain('NOT_THE_HOLDER');
    expect((await stored(id))?.status).toBe('reopen');
  });

  it('refuses a reopen that did not come from closed, by name', async () => {
    const id = await landed('awaiting_release');
    await api(adminToken, 'POST', `/api/issues/${id}/transition`, {
      toStatus: 'reopen',
      reason: 'the release failed',
    });
    const res = await undo(adminToken, id, { act: 'reopen', reason: 'try it anyway' });
    expect(JSON.stringify(res.body)).toContain('UNDO_NOT_REOPENED_FROM_CLOSE');
    expect((await stored(id))?.status).toBe('reopen');
  });
});
