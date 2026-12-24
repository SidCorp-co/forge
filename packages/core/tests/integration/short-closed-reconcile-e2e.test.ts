/**
 * ISS-1989 c1: an issue closed before a short reopened a closed issue still read `closed` beside a
 * release feed counting its short as failing (ISS-1746, ISS-1987, ISS-1977, ISS-1598 of
 * 0.4.0-dev.1115). Planted: the short written while the issue was being built, the issue then closed
 * (what the live path never sees again), and the boot reconcile run twice.
 *
 * @direct-test-of packages/core/src/issues/short-closed-reconcile.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runShortClosedReconcileOnce } from '../../src/issues/short-closed-reconcile.js';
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

const SHA = '2222222222222222222222222222222222222222';
let projectId: string;
let ownerId: string;
let token: string;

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
});

async function closedWith(
  seq: number,
  verdict: 'short' | 'pass',
  landedAt: string | null = SHA,
  newerPass = false,
) {
  const { id } = await createTestIssue(projectId, ownerId, seq, {
    status: 'in_progress',
    createdAt: new Date('2026-10-01T00:00:00Z'),
    mergedAt: new Date('2026-10-20T00:00:00Z'),
  });
  const put = await api(token, 'PUT', `/api/issues/${id}/criteria`, {
    criteria: [{ n: 1, statement: 'Health answers the version and commit' }],
  });
  expect(put.status, JSON.stringify(put.body)).toBeLessThan(300);
  const res = await api(token, 'POST', `/api/issues/${id}/verdicts`, {
    criterion: 1,
    verdict,
    reason: 'the commit half is partly there',
    identity: { kind: 'commit', sha: SHA },
    evidence: ['healthz.txt'],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await settleOutbox();
  if (newerPass) {
    const again = await api(token, 'POST', `/api/issues/${id}/verdicts`, {
      criterion: 1,
      verdict: 'pass',
      reason: 'a later pass replaces the short',
      identity: { kind: 'commit', sha: SHA },
      evidence: ['healthz.txt'],
    });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    await settleOutbox();
  }
  // the project holds the commit the short names only where the issue landed at it (ISS-2144)
  await rows(sql`UPDATE issues SET merged_commit_sha = ${landedAt} WHERE id = ${id}`);
  await seedIssueStatus(id, 'closed');
  return id;
}

const statusOf = async (id: string) =>
  (await rows<{ status: string }>(sql`SELECT status FROM issues WHERE id = ${id}`))[0]?.status;

describe('closed issues with a standing short (ISS-1989)', () => {
  it('reopens each, names it, leaves a passed one, and is idempotent', async () => {
    const shorted = await closedWith(1, 'short');
    const passed = await closedWith(2, 'pass');
    const first = await runShortClosedReconcileOnce();
    expect(first?.reopened).toEqual([{ issueId: shorted, criteria: [1] }]);
    expect(first?.refusals).toEqual([]);
    expect(await statusOf(shorted)).toBe('reopen');
    expect(await statusOf(passed)).toBe('closed');
    const said = await rows<{ reason: string | null }>(
      sql`SELECT reason FROM kernel_transitions WHERE entity_id = ${shorted} AND to_status = 'reopen'`,
    );
    expect(said[0]?.reason).toContain('Reopened by reconcile ISS-1989: criterion 1 stands judged short');
    // the move reads on the issue's own activity as every move does (`issue.statusChanged`, with its reason)
    await settleOutbox();
    const feed = await rows<{ reason: string | null }>(
      sql`SELECT payload->>'reason' AS reason FROM activity_log WHERE issue_id = ${shorted} AND action = 'issue.statusChanged' AND payload->>'to' = 'reopen'`,
    );
    expect(feed[0]?.reason).toContain('ISS-1989 reconcile');
    expect(await runShortClosedReconcileOnce()).toBeNull();
  });

  it('selects only the newest short at a held commit: an old or non-project short is never reopened, marker set or not (ISS-2144 c1)', async () => {
    const heldShort = await closedWith(4, 'short');
    const offProject = await closedWith(5, 'short', null); // ISS-33's case: judged where the project holds nothing
    const replaced = await closedWith(6, 'short', SHA, true); // a later pass replaced the short
    const first = await runShortClosedReconcileOnce();
    expect(first?.reopened).toEqual([{ issueId: heldShort, criteria: [1] }]);
    expect(await statusOf(offProject)).toBe('closed');
    expect(await statusOf(replaced)).toBe('closed');
    // the marker unset (an operator deleted it: DELETE FROM backfill_markers WHERE key = 'short-closed-reconcile'),
    // an issue put back to closed is still not selected again
    await rows(sql`DELETE FROM backfill_markers WHERE key = 'short-closed-reconcile'`);
    await rows(sql`UPDATE issues SET status = 'closed' WHERE id = ${heldShort}`);
    await rows(sql`UPDATE issues SET merged_commit_sha = NULL WHERE id = ${heldShort}`);
    const second = await runShortClosedReconcileOnce();
    expect(second?.reopened).toEqual([]);
    expect(await statusOf(heldShort)).toBe('closed');
  });

  it('refuses by name and leaves the marker unset where the machine refuses a row', async () => {
    const shorted = await closedWith(3, 'short');
    await rows(sql`UPDATE issues SET archived_at = now() WHERE id = ${shorted}`);
    const report = await runShortClosedReconcileOnce();
    expect(report?.reopened).toEqual([]);
    expect(report?.refusals).toHaveLength(1);
    expect(report?.refusals[0]?.issueId).toBe(shorted);
    expect(await statusOf(shorted)).toBe('closed');
    await rows(sql`UPDATE issues SET archived_at = NULL WHERE id = ${shorted}`);
    expect((await runShortClosedReconcileOnce())?.reopened).toHaveLength(1);
  });
});
