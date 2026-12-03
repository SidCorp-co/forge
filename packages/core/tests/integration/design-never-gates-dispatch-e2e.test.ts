/**
 * ISS-1546 (REQ-116 BC-4): no dispatch is refused for want of a design approval. An issue that builds a
 * design nobody approved is taken at every door that hands out work — the lease take, the run-session
 * preflight and the stuck read — even where the project asks every gate its strict profile holds, and
 * its design reads as the review it is. Before the change the strict profile enforced
 * the design gate and each of these refused it by name.
 *
 * @direct-test-of packages/core/src/workflows/build-link.ts
 * @direct-test-of packages/core/src/issues/blocked-by.ts
 * @direct-test-of packages/core/src/issues/standing-withheld-read.ts
 */

import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  at,
  designIssueWorld,
  gitProject,
  plantIssue,
  proposedDesign,
  say,
} from '../helpers/design-issue-world.js';
import { ok } from '../helpers/ecosystem-world.js';
import { rows } from '../helpers/factories.js';
import { underStrict } from '../helpers/project-controls.js';

designIssueWorld();

async function buildOf(design: string) {
  const issue = await plantIssue(gitProject, 'open');
  ok(
    await say('master', 'POST', at(gitProject, `/workflows/${design}/builds`), {
      issue: issue.key,
    }),
  );
  return issue;
}

describe('an issue building a design nobody approved is dispatched', () => {
  it('is taken at the lease take, the run-session preflight and the stuck read, under strict', async () => {
    const design = await proposedDesign(gitProject, 'never-approved');
    const [row] = await rows<{ design_status: string; approved_revision: number | null }>(
      sql`SELECT design_status, approved_revision FROM project_workflows WHERE id = ${design}`,
    );
    expect(row).toMatchObject({ design_status: 'proposed', approved_revision: null });
    const issue = await buildOf(design);
    const [planted] = await rows<{ iss_seq: number; owner: string }>(
      sql`SELECT iss_seq, created_by_id AS owner FROM issues WHERE id = ${issue.id}`,
    );
    const seq = planted?.iss_seq ?? 0;
    const owner = planted?.owner ?? '';

    const { refuseHeldTake, refuseHeldTakeForSeqs } = await import(
      '../../src/issues/blocked-by.js'
    );
    const { withheldAmong } = await import('../../src/issues/standing-withheld-read.js');
    await underStrict(gitProject, owner, async () => {
      await expect(refuseHeldTake(db, issue.id, 'a planted take')).resolves.toBeUndefined();
      await expect(refuseHeldTakeForSeqs(gitProject, [seq])).resolves.toBeUndefined();
      expect((await withheldAmong(gitProject, [{ id: issue.id, status: 'open' }])).size).toBe(0);
    });
  });

  it('reads the design it builds as a fact, with no refusal and no dispatchable flag', async () => {
    const design = await proposedDesign(gitProject, 'never-approved-read');
    const issue = await buildOf(design);
    const { buildsWorkflowOf } = await import('../../src/workflows/build-link.js');
    const read = await buildsWorkflowOf(issue.id);
    expect(read).toMatchObject({
      flow: 'never-approved-read',
      designStatus: 'proposed',
      approvedRevision: null,
    });
    expect(read).not.toHaveProperty('refusal');
    expect(read).not.toHaveProperty('dispatchable');
  });
});
