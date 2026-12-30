// ISS-2286 c84 (FB-1813): product debt counts only feedback its master can clear, and names who retargets.
// @direct-test-of packages/core/src/support/product-debt-read.ts
// @direct-test-of packages/core/src/support/product-debt-list.ts
// @direct-test-of packages/core/src/support/product-debt-clear.ts

import { PRODUCT_DEBT_HANDOVER } from '@forge/contracts/product-debt';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  closeWorld,
  type Doc,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestFeedback,
  createTestIssue,
  createTestProject,
  createTestRequirement,
  createTestUser,
} from '../helpers/factories.js';
import { pairTestBox } from '../helpers/paired-box.js';

let say: (who: 'owner' | 'agent', method: string, path: string, body?: unknown) => Promise<Reply>;
let projectId = '';
let ownerId = '';
let ownerName = '';
let agentId = '';
const req = { agreed: { id: '', key: '' }, draft: { id: '', key: '' } };

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const { mintPat } = await import('../../src/credentials/pat.js');
  const owner = await createTestUser({ verified: true });
  ownerId = owner.id;
  ownerName = owner.email.split('@')[0] ?? '';
  projectId = (await createTestProject(ownerId)).id;
  agentId = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(projectId, agentId, 'member');
  say = requester(app, {
    owner: await signUserToken(ownerId),
    agent: (
      await mintPat({
        permissions: ['*'],
        userId: agentId,
        name: 'master',
        projectIds: [projectId],
      })
    ).plaintext,
  });
  req.agreed = await createTestRequirement(projectId, 8101, 'Leave balance');
  req.draft = await createTestRequirement(projectId, 8102, 'Shift swaps');
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  await withKernelMarker(db, async (tx) => {
    await tx.execute(sql`
      INSERT INTO requirement_revisions
        (requirement_id, revision, state, spec, reason, author_id, author_agency, decided_by, decided_at)
      VALUES (${req.agreed.id}, 1, 'current', '{}'::jsonb, 'first cut', ${ownerId}, 'human', ${ownerId}, now())`);
    await tx.execute(
      sql`UPDATE requirements SET current_revision = 1, status = 'agreed' WHERE id = ${req.agreed.id}::uuid`,
    );
  });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const debt = async (): Promise<Doc> =>
  ok(await say('owner', 'GET', `/api/projects/${projectId}/product-debt?group=feedback&limit=200`))
    .groups.feedback;
const itemOf = async (key: string): Promise<Doc | undefined> =>
  ((await debt()).items as Doc[]).find((i) => i.key === key);

async function aboutIssue(seq: number, issueId: string): Promise<string> {
  const key = await createTestFeedback(projectId, ownerId, seq);
  await db.execute(
    sql`UPDATE feedback SET issue_id = ${issueId}::uuid WHERE project_id = ${projectId}::uuid AND fb_seq = ${seq}`,
  );
  return key;
}

const issue = (seq: number, requirementId: string | null, status = 'open') =>
  createTestIssue(projectId, ownerId, seq, {
    status,
    createdAt: new Date(),
    ...(status === 'closed' ? { mergedAt: new Date() } : {}),
    ...(requirementId ? { requirementId } : {}),
  });

describe('feedback whose issue delivers an agreed requirement is no debt (sidpeak FB-166/167/169/170)', () => {
  it('planted: an item about an issue that delivers an agreed requirement is not counted', async () => {
    const delivering = await issue(8201, req.agreed.id);
    const fb = await aboutIssue(8301, delivering.id);
    expect(await itemOf(fb)).toBeUndefined();
  });

  it('planted: an item an issue route carries, the carrier delivering an agreed requirement, is not counted', async () => {
    const carrier = await issue(8202, req.agreed.id, 'closed');
    const fb = await createTestFeedback(projectId, ownerId, 8302, [carrier.id]);
    expect(await itemOf(fb)).toBeUndefined();
  });

  it('red: the same item counts while its issue delivers only a draft, cleared through that issue', async () => {
    const drafting = await issue(8203, req.draft.id);
    const fb = await aboutIssue(8303, drafting.id);
    expect((await itemOf(fb))?.clear).toEqual({
      by: 'issue',
      issues: [drafting.key],
      door: expect.stringContaining('POST /api/projects/:id/requirements/:req/issues'),
    });
    const dropped = await issue(8204, req.agreed.id, 'dropped');
    const onDropped = await aboutIssue(8304, dropped.id);
    expect((await itemOf(onDropped))?.clear.by, 'a dropped issue delivers nothing').toBe(
      'retarget',
    );
  });

  it('counts what the status figure counts', async () => {
    const status = ok(await say('owner', 'GET', `/api/projects/${projectId}/status?days=7`));
    expect((await debt()).count).toBe(status.productDebt.feedbackUnlinked);
  });
});

describe('an item only a retarget links names who holds feedback.approve', () => {
  let fb = '';

  it('names the people holding it where the master does not', async () => {
    fb = await createTestFeedback(projectId, ownerId, 8305);
    const { clear } = (await itemOf(fb)) as Doc;
    expect(clear).toMatchObject({
      by: 'retarget',
      door: expect.stringContaining('/feedback/:fb/retarget'),
      heldBy: { who: 'people', handover: PRODUCT_DEBT_HANDOVER.people },
    });
    expect(clear.heldBy.names).toContain(ownerName);
  });

  it("the agent's own retarget is still refused PERMISSION_FORBIDDEN by name, and the item stays debt", async () => {
    const r = await say('agent', 'POST', `/api/projects/${projectId}/feedback/${fb}/retarget`, {
      requirement: req.agreed.key,
    });
    expect(r.status).toBeGreaterThanOrEqual(400);
    const [refusal] = r.json.error?.refusals ?? [];
    expect(refusal?.code).toBe('PERMISSION_FORBIDDEN');
    expect(refusal?.detail).toContain('feedback.approve');
    expect(await itemOf(fb)).toBeDefined();
  });

  it("names the master, from its own pane, once a box serves it as the project's agent", async () => {
    await pairTestBox(projectId, { pairedBy: ownerId, actsAs: agentId });
    expect((await itemOf(fb))?.clear.heldBy).toEqual({
      who: 'master',
      handover: PRODUCT_DEBT_HANDOVER.master,
    });
  });
});
