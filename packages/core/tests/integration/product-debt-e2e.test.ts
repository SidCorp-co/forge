// @direct-test-of packages/core/src/support/product-debt-read.ts
// @direct-test-of packages/core/src/support/product-debt.ts
// @direct-test-of packages/core/src/support/reply-bars-daily.ts
// @direct-test-of packages/core/src/project-status/product-debt.ts
// @direct-test-of packages/core/src/project-status/optional-sections.ts
//
// ISS-1544 (REQ-115 BC-2 and BC-5): a project's product debt is counted from the real feedback, issue,
// requirement and workflow rows. A planted feedback item and a planted issue with no requirement raise
// the debt, the daily run records it as rule `product_debt` naming the project, and linking the issue
// to a requirement takes it off the count. The project status read (`GET /api/projects/:id/status`)
// carries the same count as `productDebt` while it is above zero and leaves it out at zero.

import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { supportReplyBarDays } from '../../src/db/schema-support-replay.js';
import { readProductDebt } from '../../src/support/product-debt-read.js';
import { runDailyBars } from '../../src/support/reply-bars-daily.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestFeedback,
  createTestIssue,
  createTestProject,
  createTestRequirement,
  createTestUser,
} from '../helpers/factories.js';

let projectId = '';
let userId = '';
let issueId = '';
let requirementId = '';
let token = '';

const statusDebt = async () => {
  const res = await api(token, 'GET', `/api/projects/${projectId}/status?days=7`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as { productDebt?: Record<string, unknown> }).productDebt;
};

beforeAll(async () => {
  userId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(userId)).id;
  await addProjectMember(projectId, userId, 'owner');
  token = await userToken(userId);
});

describe('product debt over the real records', () => {
  it('a project with no work holds none', async () => {
    expect(await readProductDebt(projectId)).toMatchObject({ total: 0, sharePercent: 100 });
    expect(await statusDebt()).toBeUndefined();
  });

  it('planted: an unlinked feedback item, an unlinked issue and a draft requirement raise the debt', async () => {
    await createTestFeedback(projectId, userId, 9001);
    issueId = (
      await createTestIssue(projectId, userId, 9001, { status: 'open', createdAt: new Date() })
    ).id;
    const req = await createTestRequirement(projectId, 9001, 'A draft');
    requirementId = req.id;
    const d = await readProductDebt(projectId);
    expect(d).toMatchObject({
      feedbackOpen: 1,
      feedbackUnlinked: 1,
      issuesOpen: 1,
      issuesUnlinked: 1,
      requirementsDraft: 1,
      requirementsAgreed: 0,
      total: 3,
      sharePercent: 0,
    });
    // the status read shows the same counts, and goes red (absent) without the section's wiring
    expect(await statusDebt()).toMatchObject({
      total: 3,
      sharePercent: 0,
      feedbackUnlinked: 1,
      issuesUnlinked: 1,
      requirementsDraft: 1,
      requirementsAgreed: 0,
      workflowsNotUpdated: 0,
    });
  });

  it('the daily run goes red naming the rule and the project, once for a day', async () => {
    const run = () =>
      runDailyBars({
        now: () => new Date(Date.UTC(2026, 11, 3, 12)),
        projects: async () => [projectId],
        rooms: async () => [],
        cases: async () => ({ perCase: [], questions: 0, readable: 0, readableCases: [] }),
      });
    const first = await run();
    expect(first.breaches).toEqual([
      { projectId, room: 'product', rule: 'product_debt', stage: 'observed', reopened: [] },
    ]);
    const rows = await db
      .select()
      .from(supportReplyBarDays)
      .where(eq(supportReplyBarDays.projectId, projectId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.detail).toContain('product debt 3');
    expect((await run()).breaches).toEqual([]);
  });

  it('linking the issue to a requirement takes it off the count; a workflow changed by a landing after its design is debt', async () => {
    await db.execute(
      sql`UPDATE issues SET requirement_id = ${requirementId}::uuid WHERE id = ${issueId}::uuid`,
    );
    expect(await readProductDebt(projectId)).toMatchObject({ issuesUnlinked: 0, total: 2 });
    const wf = randomUUID();
    await db.execute(sql`INSERT INTO project_workflows
      (id, project_id, flow, kind, revision, document, written_by_user, updated_at)
      VALUES (${wf}::uuid, ${projectId}::uuid, 'checkout', 'flow', 1, '{}'::jsonb, ${userId}::uuid, now() - interval '2 days')`);
    await db.execute(sql`INSERT INTO workflow_builds (issue_id, workflow_id, project_id, linked_by_user)
      VALUES (${issueId}::uuid, ${wf}::uuid, ${projectId}::uuid, ${userId}::uuid)`);
    // a build linked before it landed built the design as it stood: no debt (FB-1653)
    expect(await readProductDebt(projectId)).toMatchObject({ workflowsNotUpdated: 0, total: 2 });
    await db.execute(
      sql`UPDATE issues SET merged_at = now() - interval '1 day' WHERE id = ${issueId}::uuid`,
    );
    // landed a day ago, linked now: the link was made after the landing, a change the design never drew
    expect(await readProductDebt(projectId)).toMatchObject({ workflowsNotUpdated: 1, total: 3 });
    await db.execute(
      sql`UPDATE project_workflows SET updated_at = now() + interval '1 minute' WHERE id = ${wf}::uuid`,
    );
    expect((await readProductDebt(projectId)).workflowsNotUpdated).toBe(0);
  });

  it("planted: a requirement's issue landed after the design's last update, with no build link, makes the design debt (FB-1653)", async () => {
    const wf = randomUUID();
    await db.execute(sql`INSERT INTO project_workflows
      (id, project_id, flow, kind, revision, document, written_by_user, updated_at)
      VALUES (${wf}::uuid, ${projectId}::uuid, 'stock-moves', 'flow', 1, '{}'::jsonb, ${userId}::uuid, now() - interval '5 days')`);
    await db.execute(sql`INSERT INTO requirement_workflows (requirement_id, workflow_id, linked_by)
      VALUES (${requirementId}::uuid, ${wf}::uuid, ${userId}::uuid)`);
    const landed = await createTestIssue(projectId, userId, 9002, {
      status: 'closed',
      createdAt: new Date(Date.now() - 3 * 86_400_000),
      mergedAt: new Date(Date.now() - 86_400_000),
      requirementId,
    });
    expect((await readProductDebt(projectId)).workflowsNotUpdated).toBe(1);
    await db.execute(
      sql`UPDATE issues SET merged_at = now() - interval '6 days' WHERE id = ${landed.id}::uuid`,
    );
    expect((await readProductDebt(projectId)).workflowsNotUpdated).toBe(0);
  });
});
