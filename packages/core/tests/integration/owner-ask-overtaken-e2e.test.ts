/**
 * ISS-2433 (FB-1942): an owner ask's `what` was fixed at filing, so the evening notice repeated a
 * reason the record had since overtaken (sid-sso ask 7e022d96 said the invite flow did not exist yet
 * while FB-2 was verified). The notice now leads each ask with its newest word: the state of the
 * records its `what` names that are verified, shipped or closed, and its carrier's last note; and
 * the carrier corrects the `what` itself through the update door, which keeps who and why.
 *
 * @direct-test-of packages/core/src/support/owner-ask-summary.ts
 * @direct-test-of packages/core/src/support/owner-ask-words.ts
 * @direct-test-of packages/core/src/support/owner-ask-store.ts
 * @direct-test-of packages/core/src/support/owner-ask-routes.ts
 * @direct-test-of packages/core/src/feedback/phases-by-seq.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestFeedback,
  createTestIssue,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

let projectId = '';
let ownerId = '';
let token = '';
let closedIssue = '';
const base = () => `/api/projects/${projectId}/support/owner-asks`;
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
  await createTestFeedback(projectId, ownerId, 2);
  await createTestFeedback(projectId, ownerId, 3);
  // a person's verify, planted under the kernel's own transaction mark
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('forge.kernel_txn', txid_current()::text, true)`);
    await tx.execute(
      sql`UPDATE feedback SET status = 'verified' WHERE project_id = ${projectId}::uuid AND fb_seq = 2`,
    );
  });
  closedIssue = (
    await createTestIssue(projectId, ownerId, 7, {
      status: 'closed',
      createdAt: new Date(),
      mergedAt: new Date(),
    })
  ).id;
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const slip = (id: string) =>
  db.execute(sql`UPDATE support_owner_asks
    SET due_at = now() - interval '1 hour', last_update_at = now() - interval '3 hours'
    WHERE id = ${id}::uuid`);

const lineOf = async (id: string): Promise<string> => {
  const { ownerAskSummaryOf } = await import('../../src/support/index.js');
  const summary = await ownerAskSummaryOf(projectId, new Date());
  return summary?.lines.find((l) => l.includes(id)) ?? '';
};

describe('an owner ask the record has overtaken, in the evening notice (ISS-2433 c1)', () => {
  let id = '';

  it('leads with the state of the feedback its what names once that is verified, never the stale what alone', async () => {
    const filed = await api(token, 'POST', base(), {
      askedBy: 'sid',
      what: 'The invite flow does not exist yet (FB-2); FB-3 still waits on triage',
      carriedBy: 'sid-sso master',
      dueAt: inHours(2),
      issueId: closedIssue,
    });
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    id = filed.body.id as string;
    await slip(id);
    const line = await lineOf(id);
    expect(line).toContain('FB-2 verified');
    expect(line).toContain('ISS-7 closed');
    expect(line.split('; asked:')[0]).not.toContain('FB-3');
    expect(line.indexOf('FB-2 verified')).toBeLessThan(line.indexOf('does not exist yet'));
  });

  it('leads with the carrier’s newest note before the what it was filed with', async () => {
    const said = await api(token, 'PATCH', `${base()}/${id}`, {
      note: 'The flow shipped on 28/12; only the owner’s go-ahead is left',
    });
    expect(said.status, JSON.stringify(said.body)).toBe(200);
    await slip(id);
    const line = await lineOf(id);
    expect(line.indexOf('newest word: The flow shipped')).toBeGreaterThan(-1);
    expect(line.indexOf('newest word: The flow shipped')).toBeLessThan(
      line.indexOf('does not exist yet'),
    );
  });
});

describe('the carrier corrects an ask’s what, recorded with who and why (ISS-2433 c2)', () => {
  let id = '';

  it('replaces the what, keeps the one it replaced with who changed it and why, and the notice reads the new one', async () => {
    const filed = await api(token, 'POST', base(), {
      askedBy: 'sid',
      what: 'Build the invite flow (FB-2)',
      carriedBy: 'sid-sso master',
      dueAt: inHours(2),
    });
    id = filed.body.id as string;
    const bare = await api(token, 'PATCH', `${base()}/${id}`, {
      correction: { what: 'Tell the owner the invite flow is live' },
    });
    expect(bare.status, JSON.stringify(bare.body)).toBe(400);
    const fixed = await api(token, 'PATCH', `${base()}/${id}`, {
      correction: {
        what: 'Tell the owner the invite flow is live',
        why: 'FB-2 was verified on 28/12, so the flow exists',
      },
    });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect(fixed.body.what).toBe('Tell the owner the invite flow is live');
    expect(fixed.body.corrections as Doc[]).toEqual([
      expect.objectContaining({
        before: 'Build the invite flow (FB-2)',
        by: ownerId,
        why: 'FB-2 was verified on 28/12, so the flow exists',
      }),
    ]);
    await slip(id);
    const line = await lineOf(id);
    expect(line).toContain('Tell the owner the invite flow is live');
    expect(line).not.toContain('Build the invite flow');
  });

  it('takes no correction on a settled ask', async () => {
    await api(token, 'PATCH', `${base()}/${id}`, { status: 'done', note: 'told him' });
    const late = await api(token, 'PATCH', `${base()}/${id}`, {
      correction: { what: 'another what', why: 'a reason' },
    });
    expect(JSON.stringify(late.body)).toContain('SUPPORT_OWNER_ASK_SETTLED');
  });
});
