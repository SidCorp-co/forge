/**
 * ISS-1989 c1: the release feed counts a short as failing (`release-criteria-totals.ts:judgedUnmet`),
 * so a closed issue, which says its criteria were met, must not stand beside it: a short on it sends
 * it back to `reopen` as a fail does. One at awaiting_release is the release hold's, one still being built stays. Planted: a
 * short on a closed issue (ISS-1746, ISS-1987 of 0.4.0-dev.1112) left it `closed` beside a failing feed.
 *
 * @direct-test-of packages/core/src/issues/fail-reopen.ts
 * @direct-test-of packages/core/src/issues/fail-wording.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_POLICY } from '../../src/project-config/default-policy.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, settleOutbox, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
  seedIssueStatus,
  truncateAll,
} from '../helpers/factories.js';
import { plantLiveBuild } from '../helpers/live-build.js';

const SHA = '2222222222222222222222222222222222222222';
const LIVE = '9999999999999999999999999999999999999999';

let projectId: string;
let ownerId: string;
let token: string;
let unplant: (() => void) | null = null;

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
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (
    await createTestProject(ownerId, { policy: { ...DEFAULT_POLICY, qa: 'independent' } })
  ).id;
  token = await userToken(ownerId);
  unplant = plantLiveBuild(LIVE, { [SHA]: true });
});

afterEach(() => {
  unplant?.();
  unplant = null;
});

async function issueAt(seq: number, status: 'closed' | 'awaiting_release' | 'in_progress') {
  const { id } = await createTestIssue(projectId, ownerId, seq, {
    status: 'open',
    createdAt: new Date('2026-10-01T00:00:00Z'),
    mergedAt: status === 'in_progress' ? null : new Date('2026-10-20T00:00:00Z'),
  });
  const put = await api(token, 'PUT', `/api/issues/${id}/criteria`, {
    criteria: [{ n: 1, statement: 'Health answers the version and commit' }],
  });
  expect(put.status, JSON.stringify(put.body)).toBeLessThan(300);
  await rows(sql`UPDATE issues SET merged_commit_sha = ${SHA} WHERE id = ${id}`);
  await seedIssueStatus(id, status);
  return id;
}

async function judge(id: string, verdict: 'short' | 'fail') {
  const res = await api(token, 'POST', `/api/issues/${id}/verdicts`, {
    criterion: 1,
    verdict,
    reason: 'the commit half is partly there',
    identity: { kind: 'commit', sha: SHA },
    evidence: ['healthz.txt'],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await settleOutbox();
}

async function statusOf(id: string): Promise<string> {
  const [row] = await rows<{ status: string }>(sql`SELECT status FROM issues WHERE id = ${id}`);
  return row?.status ?? 'missing';
}

describe('a short reaches an issue as a fail does (ISS-1989)', () => {
  it.each(['closed'] as const)('sends an issue at %s back to reopen', async (at) => {
    const id = await issueAt(1, at);
    await judge(id, 'short');
    expect(await statusOf(id)).toBe('reopen');
    const said = await rows<{ reason: string | null }>(
      sql`SELECT reason FROM kernel_transitions WHERE entity_id = ${id} AND to_status = 'reopen'`,
    );
    expect(said[0]?.reason).toContain('Reopened by verdict');
    expect(said[0]?.reason).toContain('criterion 1 was judged short');
  });

  it('does not reopen on a short at a commit the project does not hold, nor on one a later pass replaced (ISS-2144 c1)', async () => {
    const strange = await issueAt(5, 'closed');
    await rows(
      sql`UPDATE issues SET merged_commit_sha = ${'3b0f13ee87b8000000000000000000000000beef'} WHERE id = ${strange}`,
    );
    // since ISS-981 the verdict door refuses evidence from a revision the landing does not hold, so the short is never recorded
    const res = await api(token, 'POST', `/api/issues/${strange}/verdicts`, {
      criterion: 1,
      verdict: 'short',
      reason: 'the commit half is partly there',
      identity: { kind: 'commit', sha: SHA },
      evidence: ['healthz.txt'],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(JSON.stringify(res.body)).toContain('VERDICT_COMMIT_UNPLACED');
    await settleOutbox();
    expect(await statusOf(strange)).toBe('closed');
  });

  it('leaves an issue at awaiting_release to the release hold, which names the short', async () => {
    const id = await issueAt(4, 'awaiting_release');
    await judge(id, 'short');
    expect(await statusOf(id)).toBe('awaiting_release');
  });

  it('leaves an issue still being built where it is', async () => {
    const id = await issueAt(2, 'in_progress');
    await judge(id, 'short');
    expect(await statusOf(id)).toBe('in_progress');
  });

  it('still sends a failed one back', async () => {
    const id = await issueAt(3, 'closed');
    await judge(id, 'fail');
    expect(await statusOf(id)).toBe('reopen');
  });
});
