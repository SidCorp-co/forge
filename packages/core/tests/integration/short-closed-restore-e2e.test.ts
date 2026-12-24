// @direct-test-of packages/core/src/issues/short-closed-restore.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runShortClosedReconcileOnce } from '../../src/issues/short-closed-reconcile.js';
import { runShortClosedRestoreOnce } from '../../src/issues/short-closed-restore.js';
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
const OTHER = '3333333333333333333333333333333333333333';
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

async function reopenedByReconcile(seq: number, shortAt: string, landedAt: string) {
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
    verdict: 'short',
    reason: 'the commit half is partly there',
    identity: { kind: 'commit', sha: shortAt },
    evidence: ['healthz.txt'],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await settleOutbox();
  await rows(sql`UPDATE issues SET merged_commit_sha = ${landedAt} WHERE id = ${id}`);
  await seedIssueStatus(id, 'closed');
  await seedIssueStatus(id, 'reopen');
  await rows(sql`UPDATE issues SET reopen_count = reopen_count + 1 WHERE id = ${id}`);
  await rows(sql`
    INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, reason, actor_type, actor_agency, actor_id, source)
    VALUES ('issue', ${id}, 'closed', 'reopen',
            'Reopened by reconcile ISS-1989: criterion 1 stands judged short (verdict x), beside a release feed that counts it failing. correct it here',
            'user', 'agent', ${ownerId}, 'issues')`);
  return id;
}

const statusOf = async (id: string) =>
  (await rows<{ status: string }>(sql`SELECT status FROM issues WHERE id = ${id}`))[0]?.status;

describe('reconcile reopens put back (ISS-2144 c2)', () => {
  it('restores a non-held short, keeps a held one, and says why on the issue', async () => {
    const notHeld = await reopenedByReconcile(1, OTHER, SHA); // short at a commit that is not its landing
    const held = await reopenedByReconcile(2, SHA, SHA); // short AT its landing: the case that can fail
    const report = await runShortClosedRestoreOnce();
    expect(report?.restored.map((r) => r.issueId)).toEqual([notHeld]);
    expect(report?.stayed.map((r) => r.issueId)).toEqual([held]);
    expect(report?.refusals).toEqual([]);
    expect(report?.reopenTotal).toBe(2);
    expect(report?.reopenAfter).toBe(1);
    expect(await statusOf(notHeld)).toBe('closed');
    expect(await statusOf(held)).toBe('reopen');
    const said = await rows<{ body: string }>(
      sql`SELECT body FROM comments WHERE issue_id = ${notHeld} AND body LIKE 'Put back to closed%'`,
    );
    expect(said[0]?.body).toContain('ISS-1989');
    expect(said[0]?.body).toContain(report?.restored[0]?.reopenEventId ?? 'missing');
    expect(said[0]?.body).toContain(report?.restored[0]?.notHeld[0] ?? 'missing');
    const marker = await rows<{ report: { restored: unknown[]; stayed: unknown[] } }>(
      sql`SELECT report FROM backfill_markers WHERE key = 'short-closed-restore-2'`,
    );
    expect(marker[0]?.report.restored).toHaveLength(1);
    expect(marker[0]?.report.stayed).toHaveLength(1);
  });

  it('leaves an issue a person commented on, or reopened again, at reopen', async () => {
    const commented = await reopenedByReconcile(3, OTHER, SHA);
    const reopenedAgain = await reopenedByReconcile(4, OTHER, SHA);
    await rows(
      sql`INSERT INTO comments (issue_id, author_id, body) VALUES (${commented}, ${ownerId}, 'still broken for me')`,
    );
    await rows(sql`
      INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, reason, actor_type, actor_agency, actor_id, source)
      VALUES ('issue', ${reopenedAgain}, 'in_progress', 'reopen', 'a person reopened it', 'user', 'human', ${ownerId}, 'issues')`);
    const report = await runShortClosedRestoreOnce();
    expect(report?.restored).toEqual([]);
    expect(await statusOf(commented)).toBe('reopen');
    expect(await statusOf(reopenedAgain)).toBe('reopen');
  });

  it('restores a reconcile-reopen that collected a run-evidence notice and a skipped verdict (ISS-2144)', async () => {
    const id = await reopenedByReconcile(7, OTHER, SHA);
    await rows(
      sql`INSERT INTO comments (issue_id, author_id, body) VALUES (${id}, ${ownerId}, 'run evidence: the run left no result file')`,
    );
    await api(token, 'POST', `/api/issues/${id}/verdicts`, {
      criterion: 1,
      verdict: 'skipped',
      reason: 'no box to judge on',
    });
    const stuck = await reopenedByReconcile(8, SHA, SHA); // a held short stays, with its reason
    const report = await runShortClosedRestoreOnce();
    expect(report?.restored.map((r) => r.issueId)).toEqual([id]);
    expect(report?.stayed.map((r) => r.issueId)).toEqual([stuck]);
    expect(report?.candidates).toBe(
      (report?.restored.length ?? 0) +
        (report?.stayed.length ?? 0) +
        (report?.droppedTotal ?? 0) +
        (report?.refusals.length ?? 0),
    );
    expect(await statusOf(id)).toBe('closed');
  });

  it('is idempotent: a second run changes nothing', async () => {
    const id = await reopenedByReconcile(5, OTHER, SHA);
    expect((await runShortClosedRestoreOnce())?.restored).toHaveLength(1);
    expect(await runShortClosedRestoreOnce()).toBeNull();
    expect(await statusOf(id)).toBe('closed');
  });

  it('refuses by name and leaves the marker unset where the machine refuses a row', async () => {
    const id = await reopenedByReconcile(6, OTHER, SHA);
    await rows(sql`UPDATE issues SET archived_at = now() WHERE id = ${id}`);
    const report = await runShortClosedRestoreOnce();
    expect(report?.restored).toEqual([]);
    expect(report?.refusals).toHaveLength(1);
    expect(report?.refusals[0]?.issueId).toBe(id);
    expect(await statusOf(id)).toBe('reopen');
    const marker = await rows(
      sql`SELECT 1 FROM backfill_markers WHERE key = 'short-closed-restore-2'`,
    );
    expect(marker).toHaveLength(0);
  });
});

void runShortClosedReconcileOnce;
