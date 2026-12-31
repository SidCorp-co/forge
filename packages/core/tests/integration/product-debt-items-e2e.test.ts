/**
 * Product debt's list and rule (ISS-2336, FB-1653), build link removal (ISS-2335), ISS-2325 c2.
 * @direct-test-of packages/core/src/support/product-debt-read.ts
 * @direct-test-of packages/core/src/support/product-debt-list.ts
 * @direct-test-of packages/core/src/project-status/routes.ts
 * @direct-test-of packages/core/src/workflows/build-unlink.ts
 * @direct-test-of packages/core/src/workflows/build-unlink-hint.ts
 * @direct-test-of packages/core/src/workflows/build-unlink-routes.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  at,
  codesOf,
  designIssueWorld,
  gitProject,
  outsideProject,
  plantIssue,
  proposedDesign,
  say,
} from '../helpers/design-issue-world.js';
import { type Doc, ok, requester } from '../helpers/ecosystem-world.js';
import { createTestFeedback, createTestRequirement, createTestUser } from '../helpers/factories.js';

designIssueWorld();

let reporter = '';
let stranger: (method: string, path: string) => Promise<{ status: number; json: Doc }>;

beforeAll(async () => {
  reporter = (await createTestUser({ verified: true })).id;
  const { app } = await import('../../src/index.js');
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const s = requester(app, { s: await signUserToken(reporter) });
  stranger = (method, path) => s('s', method, path);
});

const debt = async (project: string, query = '') =>
  ok(await say('owner', 'GET', at(project, `/product-debt${query}`)));
const flows = async () =>
  ((await debt(gitProject)).groups.designs.items as Doc[]).map((d) => d.key);
const ago = (days: number) => new Date(Date.now() - days * 86_400_000);

async function updatedAt(design: string, when: Date) {
  await db.execute(
    sql`UPDATE project_workflows SET updated_at = ${when.toISOString()}::timestamptz WHERE id = ${design}::uuid`,
  );
}
async function landedAt(issue: string, when: Date) {
  await db.execute(
    sql`UPDATE issues SET merged_at = ${when.toISOString()}::timestamptz WHERE id = ${issue}::uuid`,
  );
}
async function delivers(issue: string, requirement: string) {
  await db.execute(
    sql`UPDATE issues SET requirement_id = ${requirement}::uuid WHERE id = ${issue}::uuid`,
  );
}
async function linkRequirement(requirement: string, design: string) {
  await db.execute(sql`INSERT INTO requirement_workflows (requirement_id, workflow_id, linked_by)
    VALUES (${requirement}::uuid, ${design}::uuid, ${reporter}::uuid)`);
}
const link = (design: string, issue: string) =>
  say('master', 'POST', at(gitProject, `/workflows/${design}/builds`), { issue });
const unlink = (design: string, issue: string, reason = 'linked by mistake') =>
  say('master', 'DELETE', at(gitProject, `/workflows/${design}/builds`), { issue, reason });

describe('which designs count as touched and not updated (FB-1653)', () => {
  it('planted: a build linked right after approval is not stale, before or after it lands', async () => {
    const design = await proposedDesign(gitProject, 'debt-normal-order');
    await updatedAt(design, ago(10));
    const issue = await plantIssue(gitProject, 'in_progress');
    ok(await link(design, issue.key));
    expect(await flows()).not.toContain('debt-normal-order');
    await landedAt(issue.id, new Date(Date.now() + 60_000));
    expect(await flows()).not.toContain('debt-normal-order');
  });

  it("planted: a requirement's issue landed after the design's last update, with no build link, makes it count until the design is updated", async () => {
    const design = await proposedDesign(gitProject, 'debt-requirement-landings');
    await updatedAt(design, ago(5));
    const req = await createTestRequirement(gitProject, 7101, 'Stock moves');
    await linkRequirement(req.id, design);
    const issue = await plantIssue(gitProject, 'closed', { mergedAt: ago(1) });
    await delivers(issue.id, req.id);
    const listed = ((await debt(gitProject)).groups.designs.items as Doc[]).find(
      (d) => d.key === 'debt-requirement-landings',
    );
    expect(listed?.touchedBy).toEqual([
      expect.objectContaining({
        id: issue.id,
        key: issue.key,
        via: 'requirement',
        requirement: 'REQ-7101',
      }),
    ]);
    expect(listed?.touchedBy[0].linkedAt).toEqual(expect.any(String));
    await updatedAt(design, new Date());
    expect(await flows()).not.toContain('debt-requirement-landings');
  });

  it('the issue a revision of the design was drawn under is no change made beside it', async () => {
    const drawing = await plantIssue(gitProject, 'in_progress');
    const design = await proposedDesign(gitProject, 'debt-drawn-under', drawing.key);
    await updatedAt(design, ago(5));
    const req = await createTestRequirement(gitProject, 7102, 'Drawn under');
    await linkRequirement(req.id, design);
    await delivers(drawing.id, req.id);
    await landedAt(drawing.id, ago(1));
    expect(await flows()).not.toContain('debt-drawn-under');
  });
});

describe('a mistaken build link is removed with a reason (ISS-2335)', () => {
  let wrong = '';
  let right = '';
  let issue = { id: '', key: '' };

  it('planted: a build linked after it landed counts, and removing the link clears it with no revision', async () => {
    wrong = await proposedDesign(gitProject, 'debt-wrong-design');
    right = await proposedDesign(gitProject, 'debt-right-design');
    await updatedAt(wrong, ago(5));
    issue = await plantIssue(gitProject, 'closed', { mergedAt: ago(2) });
    ok(await link(wrong, issue.key));
    const listed = ((await debt(gitProject)).groups.designs.items as Doc[]).find(
      (d) => d.key === 'debt-wrong-design',
    );
    expect(listed?.touchedBy).toEqual([expect.objectContaining({ key: issue.key, via: 'build' })]);
    const [revision] = (await db.execute(
      sql`SELECT revision, updated_at FROM project_workflows WHERE id = ${wrong}::uuid`,
    )) as unknown as Array<{ revision: number; updated_at: string }>;

    const removed = ok(
      await unlink(wrong, issue.key, 'It builds the site screens, not this design.'),
    );
    expect(removed.act).toBe('unlink_build');
    expect(await flows()).not.toContain('debt-wrong-design');
    const [after] = (await db.execute(
      sql`SELECT revision, updated_at FROM project_workflows WHERE id = ${wrong}::uuid`,
    )) as unknown as Array<{ revision: number; updated_at: string }>;
    expect(after).toEqual(revision);
  });

  it('the design’s builds and the issue’s run no longer read the link', async () => {
    const design = ok(await say('master', 'GET', at(gitProject, `/workflows/${wrong}/design`)));
    expect((design.builds as Doc[]).map((b) => b.issueId)).not.toContain(issue.id);
    const { buildsWorkflowOf } = await import('../../src/workflows/build-link.js');
    expect(await buildsWorkflowOf(issue.id)).toBeNull();
  });

  it('the removal is kept on the issue: the design, who, when and why', async () => {
    const events = ok(await say('owner', 'GET', `/api/issues/${issue.id}/events?kind=decision`));
    const record = (events.items as Doc[]).find((e) =>
      (e.fields as Doc[]).some((f) => f.key === 'workflow' && f.value === 'debt-wrong-design'),
    );
    expect(record).toBeDefined();
    const field = (k: string) => ((record?.fields ?? []) as Doc[]).find((f) => f.key === k)?.value;
    expect(field('reason')).toBe('It builds the site screens, not this design.');
    expect(field('workflow-id')).toBe(wrong);
    expect(record?.actorId).toEqual(expect.any(String));
    expect(record?.createdAt).toEqual(expect.any(String));
  });

  it('the issue links to the design it builds, and a second link names the removal door', async () => {
    ok(await link(right, issue.key));
    const twice = await link(wrong, issue.key);
    expect(codesOf(twice)).toEqual(['WORKFLOW_BUILD_ALREADY_LINKED']);
    expect(JSON.stringify(twice.json)).toContain(
      `DELETE /api/projects/${gitProject}/workflows/${right}/builds`,
    );
  });

  it('removing a link that is not there is refused by name and changes nothing', async () => {
    const missing = await unlink(wrong, issue.key);
    expect(missing.status).toBe(404);
    expect(codesOf(missing)).toEqual(['WORKFLOW_BUILD_NOT_LINKED']);
    const { buildsWorkflowOf } = await import('../../src/workflows/build-link.js');
    expect((await buildsWorkflowOf(issue.id))?.workflowId).toBe(right);
  });
});

describe('the list of what product debt counts (ISS-2336)', () => {
  it('a project with no debt answers empty groups, and a stranger is refused', async () => {
    const read = await debt(outsideProject);
    expect(read.total).toBe(0);
    for (const g of ['feedback', 'issues', 'requirements']) {
      expect(read.groups[g]).toEqual({ count: 0, items: [], more: null });
    }
    expect(read.groups.designs).toEqual({
      count: 0,
      items: [],
      more: null,
      clearedBy: expect.any(Array),
    });
    expect([403, 404]).toContain((await stranger('GET', at(gitProject, '/product-debt'))).status);
  });

  it('planted: one item of each group is listed with its key, title and date, and leaves once settled', async () => {
    await createTestFeedback(gitProject, reporter, 7201);
    const parked = await plantIssue(gitProject, 'on_hold');
    const read = await debt(gitProject);
    const keys = (g: string) => (read.groups[g].items as Doc[]).map((i) => i.key);
    expect(keys('feedback')).toContain('FB-7201');
    expect(keys('issues')).toContain(parked.key);
    expect(keys('requirements')).toEqual(expect.arrayContaining(['REQ-7101', 'REQ-7102']));
    for (const g of ['feedback', 'issues', 'requirements', 'designs']) {
      for (const item of read.groups[g].items as Doc[]) {
        expect(item).toEqual(
          expect.objectContaining({
            id: expect.any(String),
            title: expect.any(String),
            at: expect.any(String),
          }),
        );
      }
      const dates = (read.groups[g].items as Doc[]).map((i) => i.at as string);
      expect(dates).toEqual([...dates].sort());
    }

    const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
    await withKernelMarker(db, async (tx) => {
      await tx.execute(
        sql`UPDATE feedback SET status = 'declined' WHERE fb_seq = 7201 AND project_id = ${gitProject}::uuid`,
      );
      await tx.execute(
        sql`UPDATE requirements SET status = 'dropped' WHERE req_seq = 7102 AND project_id = ${gitProject}::uuid`,
      );
    });
    const after = await debt(gitProject);
    expect((after.groups.feedback.items as Doc[]).map((i) => i.key)).not.toContain('FB-7201');
    expect((after.groups.requirements.items as Doc[]).map((i) => i.key)).not.toContain('REQ-7102');
    expect(after.groups.feedback.count).toBe(read.groups.feedback.count - 1);
  });

  it('planted (ISS-2325 c2): a parked issue with no requirement leaves the count once marked not user-visible', async () => {
    const parked = await plantIssue(gitProject, 'on_hold');
    const before = await debt(gitProject, '?group=issues&limit=200');
    expect((before.groups.issues.items as Doc[]).map((i) => i.key)).toContain(parked.key);
    await db.execute(sql`UPDATE issues SET user_visible = false WHERE id = ${parked.id}::uuid`);
    const after = await debt(gitProject, '?group=issues&limit=200');
    expect((after.groups.issues.items as Doc[]).map((i) => i.key)).not.toContain(parked.key);
    expect(after.groups.issues.count).toBe(before.groups.issues.count - 1);
  });

  it('planted (FB-1885): feedback whose carrying issue is marked not user-visible leaves the count, and comes back once marked visible', async () => {
    await createTestFeedback(gitProject, reporter, 7204);
    const carrier = await plantIssue(gitProject, 'in_progress');
    const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
    await withKernelMarker(db, (tx) =>
      tx.execute(
        sql`UPDATE feedback SET issue_id = ${carrier.id}::uuid WHERE fb_seq = 7204 AND project_id = ${gitProject}::uuid`,
      ),
    );
    const listed = async () => {
      const read = await debt(gitProject, '?group=feedback&limit=200');
      return { keys: (read.groups.feedback.items as Doc[]).map((i) => i.key), read };
    };
    const before = await listed();
    expect(before.keys).toContain('FB-7204');
    const mark = (visible: boolean) =>
      db.execute(sql`UPDATE issues SET user_visible = ${visible} WHERE id = ${carrier.id}::uuid`);
    await mark(false);
    const hidden = await listed();
    expect(hidden.keys).not.toContain('FB-7204');
    expect(hidden.read.groups.feedback.count).toBe(before.read.groups.feedback.count - 1);
    await mark(true);
    expect((await listed()).keys).toContain('FB-7204');
  });

  it('planted (ISS-2406 c6): feedback carried by two issues counts until both are marked not user-visible', async () => {
    await createTestFeedback(gitProject, reporter, 7205);
    const first = await plantIssue(gitProject, 'in_progress');
    const second = await plantIssue(gitProject, 'in_progress');
    const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
    await withKernelMarker(db, async (tx) => {
      const [fb] = (await tx.execute(
        sql`UPDATE feedback SET status = 'triaged', route = 'issue', issue_id = ${first.id}::uuid
            WHERE fb_seq = 7205 AND project_id = ${gitProject}::uuid RETURNING id`,
      )) as unknown as Array<{ id: string }>;
      await tx.execute(sql`INSERT INTO feedback_route_issues (feedback_id, issue_id)
        VALUES (${fb?.id}::uuid, ${first.id}::uuid), (${fb?.id}::uuid, ${second.id}::uuid)`);
    });
    const keys = async () =>
      ((await debt(gitProject, '?group=feedback&limit=200')).groups.feedback.items as Doc[]).map(
        (i) => i.key,
      );
    const hide = (id: string) =>
      db.execute(sql`UPDATE issues SET user_visible = false WHERE id = ${id}::uuid`);
    expect(await keys()).toContain('FB-7205');
    await hide(first.id);
    expect(await keys(), 'one carrier still unmarked keeps the item counted').toContain('FB-7205');
    await hide(second.id);
    expect(await keys()).not.toContain('FB-7205');
  });

  it('each group counts what the status figures say, at the same moment', async () => {
    const list = await debt(gitProject);
    const status = ok(await say('owner', 'GET', at(gitProject, '/status?days=7'))).productDebt;
    expect(list.total).toBe(status.total);
    expect(list.groups.feedback.count).toBe(status.feedbackUnlinked);
    expect(list.groups.issues.count).toBe(status.issuesUnlinked);
    expect(list.groups.requirements.count).toBe(status.requirementsDraft);
    expect(list.groups.designs.count).toBe(status.workflowsNotUpdated);
  });

  it('a group too long for one page says how many it holds and the read for the rest', async () => {
    await createTestFeedback(gitProject, reporter, 7202);
    await createTestFeedback(gitProject, reporter, 7203);
    const first = await debt(gitProject, '?group=feedback&limit=1');
    expect(Object.keys(first.groups)).toEqual(['feedback']);
    const total = first.groups.feedback.count as number;
    expect(total).toBeGreaterThanOrEqual(2);
    expect(first.groups.feedback.items).toHaveLength(1);
    expect(first.groups.feedback.more).toEqual({
      remaining: total - 1,
      next: `/api/projects/${gitProject}/product-debt?group=feedback&offset=1&limit=1`,
    });
    const next = ok(await say('owner', 'GET', first.groups.feedback.more.next));
    expect(next.groups.feedback.items[0].id).not.toBe(first.groups.feedback.items[0].id);
    const wrong = await say('owner', 'GET', at(gitProject, '/product-debt?offset=1'));
    expect(wrong.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(wrong.json)).toContain('group');
  });

  it('a random id reads as no project', async () => {
    expect(
      (await say('owner', 'GET', at(randomUUID(), '/product-debt'))).status,
    ).toBeGreaterThanOrEqual(400);
  });
});
