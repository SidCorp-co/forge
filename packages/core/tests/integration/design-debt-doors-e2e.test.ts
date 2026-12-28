/**
 * The doors a master clears a design's product debt through (ISS-2289): a workflow named by its flow
 * on every call (c91), a landed issue recorded as changing none of a design's steps (c90), and the
 * issue a design write names once the one its last revision was drawn under is closed (c92).
 * @direct-test-of packages/core/src/workflows/workflow-ref.ts
 * @direct-test-of packages/core/src/workflows/routes.ts
 * @direct-test-of packages/core/src/workflows/build-unlink-routes.ts
 * @direct-test-of packages/core/src/requirements/link-routes.ts
 * @direct-test-of packages/core/src/workflows/design-unchanged.ts
 * @direct-test-of packages/core/src/workflows/unchanged-routes.ts
 * @direct-test-of packages/core/src/support/product-debt-read.ts
 * @direct-test-of packages/core/src/support/product-debt-list.ts
 * @direct-test-of packages/core/src/workflows/design.ts
 */

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  at,
  codesOf,
  decide,
  designIssueWorld,
  designOf,
  gitProject,
  outsideProject,
  plantIssue,
  proposedDesign,
  say,
  writeChanged,
} from '../helpers/design-issue-world.js';
import { type Doc, ok } from '../helpers/ecosystem-world.js';
import { createTestRequirement } from '../helpers/factories.js';

designIssueWorld();

const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
const debtDesigns = async () =>
  ok(await say('owner', 'GET', at(gitProject, '/product-debt?group=designs&limit=200'))).groups
    .designs;
const counted = async (flow: string) =>
  ((await debtDesigns()).items as Doc[]).find((d) => d.key === flow);

async function updatedAt(design: string, when: Date) {
  await db.execute(
    sql`UPDATE project_workflows SET updated_at = ${when.toISOString()}::timestamptz WHERE id = ${design}::uuid`,
  );
}
async function delivers(issue: string, requirement: string) {
  await db.execute(
    sql`UPDATE issues SET requirement_id = ${requirement}::uuid WHERE id = ${issue}::uuid`,
  );
}
const linkRequirement = async (req: string, flow: string) =>
  ok(
    await say('master', 'POST', at(gitProject, `/requirements/${req}/workflows`), {
      workflowId: flow,
    }),
  );
async function closeIssue(id: string) {
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  await withKernelMarker(db, (tx) =>
    tx.execute(sql`UPDATE issues SET status = 'closed', merged_at = now() WHERE id = ${id}::uuid`),
  );
}
const issueCount = async () => {
  const [row] = (await db.execute(
    sql`SELECT count(*)::int AS n FROM issues WHERE project_id = ${gitProject}::uuid`,
  )) as unknown as Array<{ n: number }>;
  return row?.n ?? 0;
};
const unchanged = (design: string, body: Doc) =>
  say('master', 'POST', at(gitProject, `/workflows/${design}/unchanged`), body);

describe('every workflow call takes the flow name as well as the id (c91)', () => {
  const FLOW = 'by-flow-orders';
  let id = '';

  it('planted: the design is read by its flow exactly as by its id', async () => {
    id = await proposedDesign(gitProject, FLOW);
    for (const path of ['', '/design', '/system-graph', '/design/repins']) {
      const byId = await say('master', 'GET', at(gitProject, `/workflows/${id}${path}`));
      const byFlow = await say('master', 'GET', at(gitProject, `/workflows/${FLOW}${path}`));
      expect(byId.status, path).not.toBe(400);
      expect({ status: byFlow.status, json: byFlow.json }, path).toEqual({
        status: byId.status,
        json: byId.json,
      });
    }
  });

  it('is revised, proposed, linked as a build and unlinked by its flow alone', async () => {
    const drawing = await plantIssue(gitProject, 'in_progress');
    const read = ok(await say('master', 'GET', at(gitProject, `/workflows/${FLOW}`)));
    const written = ok(
      await say('master', 'PUT', at(gitProject, `/workflows/${FLOW}`), {
        baseRevision: read.revision,
        document: { ...read.document, summary: `${read.document.summary} (by flow)` },
        issue: drawing.key,
      }),
    );
    expect(written.revision).toBe(read.revision + 1);
    const proposed = ok(
      await say('master', 'POST', at(gitProject, `/workflows/${FLOW}/design/propose`), {
        revision: written.revision,
        issue: drawing.key,
      }),
    );
    expect(proposed.status).toBe('proposed');
    const build = await plantIssue(gitProject, 'open');
    ok(
      await say('master', 'POST', at(gitProject, `/workflows/${FLOW}/builds`), {
        issue: build.key,
      }),
    );
    expect(((await designOf(gitProject, id)).builds as Doc[]).map((b) => b.issueId)).toContain(
      build.id,
    );
    ok(
      await say('master', 'DELETE', at(gitProject, `/workflows/${FLOW}/builds`), {
        issue: build.key,
        reason: 'linked by flow to test it',
      }),
    );
  });

  it('is linked to a requirement and unlinked from it by its flow', async () => {
    const req = await createTestRequirement(gitProject, 7301, 'Orders by flow');
    ok(
      await say('master', 'POST', at(gitProject, '/requirements/REQ-7301/workflows'), {
        workflowId: FLOW,
      }),
    );
    const linked = (await db.execute(
      sql`SELECT workflow_id FROM requirement_workflows WHERE requirement_id = ${req.id}::uuid`,
    )) as unknown as Array<{ workflow_id: string }>;
    expect(linked.map((r) => r.workflow_id)).toEqual([id]);
    ok(await say('master', 'DELETE', at(gitProject, `/requirements/REQ-7301/workflows/${FLOW}`)));
  });

  it('a flow the project in the path does not hold is refused as not found, naming it', async () => {
    await proposedDesign(outsideProject, 'only-outside');
    for (const flow of ['no-such-flow', 'only-outside']) {
      const res = await say('master', 'GET', at(gitProject, `/workflows/${flow}/design`));
      expect(res.status, flow).toBe(404);
      expect(JSON.stringify(res.json)).toContain(flow);
    }
  });
});

describe('a landed issue that changed none of a design’s steps is recorded so (c90)', () => {
  const FLOW = 'debt-unchanged-list';
  let design = '';
  let first = { id: '', key: '' };

  it('planted: counted through its requirement, cleared by the record with no revision', async () => {
    design = await proposedDesign(gitProject, FLOW);
    await updatedAt(design, ago(5));
    const req = await createTestRequirement(gitProject, 7302, 'Message list');
    await linkRequirement('REQ-7302', FLOW);
    first = await plantIssue(gitProject, 'closed', { mergedAt: ago(2) });
    await delivers(first.id, req.id);
    expect((await counted(FLOW))?.touchedBy).toEqual([
      expect.objectContaining({ key: first.key, via: 'requirement' }),
    ]);
    expect((await debtDesigns()).clearedBy).toEqual(
      expect.arrayContaining([expect.stringContaining('/workflows/:workflow/unchanged')]),
    );
    const before = await designOf(gitProject, design);

    const recorded = ok(
      await unchanged(design, { issue: first.key, reason: 'It only changed the deployment.' }),
    );
    expect(recorded.act).toBe('record_unchanged');
    expect(await counted(FLOW)).toBeUndefined();
    const after = await designOf(gitProject, design);
    expect(after.revision).toBe(before.revision);
    expect(after.status).toBe(before.status);
    expect(after.builds).toEqual(before.builds);
  });

  it('the record is kept on the issue: the design, who, when and why', async () => {
    const events = ok(await say('owner', 'GET', `/api/issues/${first.id}/events?kind=decision`));
    const record = (events.items as Doc[]).find((e) =>
      (e.fields as Doc[]).some((f) => f.key === 'design-unchanged' && f.value === design),
    );
    const field = (k: string) => ((record?.fields ?? []) as Doc[]).find((f) => f.key === k)?.value;
    expect(field('workflow')).toBe(FLOW);
    expect(field('reason')).toBe('It only changed the deployment.');
    expect(record?.actorId).toEqual(expect.any(String));
    expect(record?.createdAt).toEqual(expect.any(String));
  });

  it('another issue landing later counts the design again, for that issue alone', async () => {
    const req = (await db.execute(
      sql`SELECT requirement_id FROM issues WHERE id = ${first.id}::uuid`,
    )) as unknown as Array<{ requirement_id: string }>;
    const second = await plantIssue(gitProject, 'closed', { mergedAt: ago(1) });
    await delivers(second.id, req[0]?.requirement_id as string);
    expect((await counted(FLOW))?.touchedBy).toEqual([
      expect.objectContaining({ key: second.key }),
    ]);
  });

  it('works for an issue counted through a correct build link, named by flow', async () => {
    const flow = 'debt-unchanged-build';
    const id = await proposedDesign(gitProject, flow);
    await updatedAt(id, ago(5));
    const landed = await plantIssue(gitProject, 'closed', { mergedAt: ago(2) });
    ok(
      await say('master', 'POST', at(gitProject, `/workflows/${id}/builds`), { issue: landed.key }),
    );
    expect((await counted(flow))?.touchedBy).toEqual([expect.objectContaining({ via: 'build' })]);
    ok(await unchanged(flow, { issue: landed.key, reason: 'It fixed a typo in a label.' }));
    expect(await counted(flow)).toBeUndefined();
    expect(((await designOf(gitProject, id)).builds as Doc[]).map((b) => b.issueId)).toContain(
      landed.id,
    );
  });

  it('an empty reason is refused by name and records nothing', async () => {
    const res = await unchanged(design, { issue: first.key, reason: '  ' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.json)).toContain('reason');
  });
});

describe('the issue a design write names once its last drawing issue is closed (c92)', () => {
  async function approvedUnderClosed(flow: string) {
    const drawing = await plantIssue(gitProject, 'in_progress');
    const id = await proposedDesign(gitProject, flow, drawing.key);
    ok(await decide(gitProject, id, 1, 'approve'));
    await closeIssue(drawing.id);
    return { id, drawing };
  }

  it('a write naming none is refused, pointing to the product debt section', async () => {
    const { id } = await approvedUnderClosed('debt-closed-none');
    const res = await writeChanged(gitProject, id);
    expect(codesOf(res)).toEqual(['WORKFLOW_DESIGN_ISSUE_REQUIRED']);
    expect(res.json.error.refusals[0].detail).toContain(
      '`GET /api/guides/room-agent-record.md` (Product debt)',
    );
  });

  it('planted: naming a design-only issue, the revision is written at the first try and approved', async () => {
    const { id } = await approvedUnderClosed('debt-closed-design-only');
    const designOnly = await plantIssue(gitProject, 'in_progress');
    const written = ok(await writeChanged(gitProject, id, designOnly.key));
    ok(await decide(gitProject, id, written.revision, 'approve'));
    expect((await designOf(gitProject, id)).status).toBe('approved');
  });

  it('planted: naming the closed issue it was last drawn under files no issue and is approved', async () => {
    const { id, drawing } = await approvedUnderClosed('debt-closed-drawn-under');
    const count = await issueCount();
    const written = ok(await writeChanged(gitProject, id, drawing.key));
    ok(await decide(gitProject, id, written.revision, 'approve'));
    expect((await designOf(gitProject, id)).status).toBe('approved');
    expect(await issueCount()).toBe(count);
  });
});
