/**
 * ISS-2424: the approve step weighs a carried criterion as the release list and page do. Planted
 * from sidpeak 0.91.0 / ISS-262 c3: approval asked at 60d795a99, where the judge failed c3; the fix
 * landed at 716f3a94e and passed there; the run reported its range up to 19a7d32c3 and owes its tag
 * on that head. The list counted the later in-lineage pass and told the approver to approve, and
 * the approve step, reading only the build approval was asked at, refused it as not proven.
 *
 * @direct-test-of packages/core/src/release-batch/approval-checklist.ts
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { replaceCriteria } from '../../src/issues/criteria/service.js';
import { approvalFactsOf } from '../../src/release-batch/approval-checklist.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
  seedIssueStatus,
  truncateAll,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const FAILED_AT = `60d795a99${'0'.repeat(31)}`;
const PASSED_AT = `716f3a94e${'0'.repeat(31)}`;
const HEAD = `19a7d32c3${'0'.repeat(31)}`;
const FILE = 'src/orders/checkout.ts';

const world = { projectId: '', ownerId: '' };

beforeEach(async () => {
  await truncateAll();
  world.ownerId = (await createTestUser({ verified: true })).id;
  world.projectId = (await createTestProject(world.ownerId)).id;
  await addProjectMember(world.projectId, world.ownerId, 'admin');
  await seedProjectDocument(world.projectId, world.ownerId, {
    environments: {},
    extra: { release: { approval: { required: true } } } as never,
  });
});

/** The judge's verdict on `criterionId`, at `commit`, recorded at `at`. */
async function verdict(
  issueId: string,
  criterionId: string,
  kind: 'pass' | 'fail',
  commit: string,
  at: string,
) {
  await db.execute(sql`
    INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, identity_kind, commit_sha,
                                    author_user_id, author_agency, judge, created_at)
    VALUES (${criterionId}, ${issueId}, ${kind}, ${`${kind} at ${commit.slice(0, 9)}`}, 'commit',
            ${commit}, ${world.ownerId}, 'agent', 'qa', ${at})
  `);
}

/** 0.91.0 cut with ISS-262, its range reported up to HEAD listing `listed`, approval asked at FAILED_AT. */
async function sidpeak091(listed: string): Promise<{ runId: string; issueId: string }> {
  const issue = await createTestIssue(world.projectId, world.ownerId, 262, {
    status: 'in_progress',
    createdAt: new Date('2027-01-01T06:00:00Z'),
  });
  await replaceCriteria(issue.id, [{ n: 3, statement: 'The checkout total includes shipping' }]);
  await seedIssueStatus(issue.id, 'awaiting_release');
  const [c3] = await rows<{ id: string }>(sql`
    SELECT id FROM issue_criteria WHERE issue_id = ${issue.id} AND n = 3 AND retired_at IS NULL`);
  if (!c3) throw new Error('no criterion planted');
  await verdict(issue.id, c3.id, 'fail', FAILED_AT, '2027-01-01T07:43:00Z');
  await verdict(issue.id, c3.id, 'pass', PASSED_AT, '2027-01-01T12:38:00Z');
  const metadata = {
    source: 'release-batch',
    issueIds: [issue.id],
    tagOwed: { name: 'v0.91.0', commit: HEAD, from: 'range', at: '2027-01-01T12:30:00Z' },
    range: {
      state: 'read',
      base: FAILED_AT,
      head: HEAD,
      changed: [{ path: FILE, change: 'changed' }],
      commits: [{ sha: listed, subject: 'fix: shipping in the checkout total', paths: [FILE] }],
    },
  };
  const [run] = await rows<{ id: string }>(sql`
    INSERT INTO pipeline_runs (project_id, kind, status, release_version, metadata)
    VALUES (${world.projectId}, 'system', 'running', '0.91.0', ${JSON.stringify(metadata)}::jsonb)
    RETURNING id`);
  if (!run) throw new Error('no run planted');
  await db.execute(sql`UPDATE issues SET release_batch_run_id = ${run.id} WHERE id = ${issue.id}`);
  await db.execute(sql`
    INSERT INTO release_approvals (project_id, run_id, requested_by_user, evidence_commit, evidence_reading)
    VALUES (${world.projectId}, ${run.id}, ${world.ownerId}, ${FAILED_AT}, 'GET /api/health 200')`);
  return { runId: run.id, issueId: issue.id };
}

describe('the approve step counts a later in-lineage pass over an earlier fail (ISS-2424)', () => {
  it('sidpeak 0.91.0, approval asked at the failing build: ISS-262 c3 passed at an ancestor of the head is proven', async () => {
    const { runId } = await sidpeak091(PASSED_AT);
    const facts = await approvalFactsOf(world.projectId, runId, FAILED_AT);
    expect(facts.unproven).toEqual([]);
    expect(facts.criteria).toEqual([{ issue: 'ISS-262', n: 3 }]);
  });

  it('a pass at a commit the release does not show it holds supersedes nothing: c3 stays failing', async () => {
    const { runId } = await sidpeak091(`f${'1'.repeat(39)}`);
    const facts = await approvalFactsOf(world.projectId, runId, FAILED_AT);
    expect(facts.unproven).toEqual([{ issue: 'ISS-262', n: 3, standing: 'fail' }]);
  });
});
