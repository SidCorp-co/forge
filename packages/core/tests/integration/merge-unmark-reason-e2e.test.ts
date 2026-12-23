/**
 * @direct-test-of packages/core/src/issues/merge-marker.ts
 * @direct-test-of packages/core/src/issues/landed-at.ts
 * @direct-test-of packages/core/src/issues/mark-trail.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { seedIssueStatus } from '../helpers/factories.js';
import {
  issue,
  issueRow,
  rows,
  seedWorld,
  stampObserved,
  world,
} from '../helpers/host-merge-world.js';

beforeAll(async () => {
  testEnv();
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const WRONG = '6a40f293'.repeat(5);
const REAL = 'b87cbba2'.repeat(5);
const REASON = 'the mark named the commit of a sibling round, not this work';

const codeOf = (body: unknown) => {
  const b = body as { error?: { code?: string; refusals?: Array<{ code: string }> } };
  return b.error?.refusals?.[0]?.code ?? b.error?.code ?? null;
};

const unmark = (id: string, body?: Record<string, unknown>) =>
  api(world.token, 'DELETE', `/api/issues/${id}/merge`, body);
const mark = (id: string, body: Record<string, unknown>) =>
  api(world.token, 'POST', `/api/issues/${id}/merge`, body);

async function history(id: string) {
  const res = await api(world.token, 'GET', `/api/issues/${id}/activity`);
  const items = (res.body as { items: Array<{ action: string; payload: Record<string, unknown> }> })
    .items;
  return items
    .filter((i) => i.action === 'issue.mergeMarked' || i.action === 'issue.mergeUnmarked')
    .reverse();
}

describe('an unmark says why and leaves a record of its own (ISS-2122)', () => {
  beforeEach(async () => seedWorld({ approval: { required: true } }));

  it('refuses an unmark with no reason by name, stating the shape, and changes nothing', async () => {
    const id = await issue(1, 'awaiting_release');
    await stampObserved(id, WRONG, '2026-11-06T03:00:00.000Z');
    for (const body of [undefined, {}, { reason: '   ' }]) {
      const res = await unmark(id, body);
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(codeOf(res.body)).toBe('UNMARK_REASON_MISSING');
      expect(JSON.stringify(res.body)).toContain('{ \\"reason\\"');
    }
    expect((await issueRow(id))?.merged_commit_sha).toBe(WRONG);
    expect(await history(id)).toEqual([]);
  });

  it('refuses a reason on a mark by name', async () => {
    const id = await issue(2, 'awaiting_release');
    const res = await mark(id, { target: 'main', reason: 'why' });
    expect(codeOf(res.body)).toBe('MARK_TAKES_NO_REASON');
  });

  it('unmarks with a reason, records prior sha, actor and reason, and a re-mark reads mark, unmark, mark', async () => {
    const id = await issue(3, 'awaiting_release');
    const first = await mark(id, { target: 'main', note: 'round 1' });
    expect(first.status, JSON.stringify(first.body)).toBe(200);

    const res = await unmark(id, { reason: REASON });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ action: 'unmarked' });
    expect((await issueRow(id))?.merged_at).toBeNull();

    const [row] = await rows<{ actor_id: string; payload: Record<string, unknown> }>(sql`
      SELECT actor_id, payload FROM activity_log
       WHERE issue_id = ${id} AND action = 'issue.mergeUnmarked'`);
    expect(row?.actor_id).toBe(world.ownerId);
    expect(row?.payload).toMatchObject({ reason: REASON });
    expect(row?.payload.priorMergedAt).toBeTruthy();

    const again = await mark(id, { target: 'main', note: 'round 2' });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const seen = await history(id);
    expect(seen.map((h) => h.action)).toEqual([
      'issue.mergeMarked',
      'issue.mergeUnmarked',
      'issue.mergeMarked',
    ]);
    expect(seen[1]?.payload).toMatchObject({ reason: REASON });
  });

  it('keeps the observed commit it withdrew on the record', async () => {
    const id = await issue(4, 'awaiting_release');
    await stampObserved(id, REAL, '2026-11-06T03:00:00.000Z');
    expect((await unmark(id, { reason: REASON })).status).toBe(200);
    const [row] = await rows<{ payload: Record<string, unknown> }>(sql`
      SELECT payload FROM activity_log WHERE issue_id = ${id} AND action = 'issue.mergeUnmarked'`);
    expect(row?.payload).toMatchObject({ priorCommit: REAL, reason: REASON });
  });

  it('leaves a closed issue to its own refusal, reason or not', async () => {
    const id = await issue(5, 'awaiting_release');
    await stampObserved(id, WRONG, '2026-11-06T03:00:00.000Z');
    await seedIssueStatus(id, 'closed');
    for (const body of [{}, { reason: REASON }]) {
      const res = await unmark(id, body);
      expect(res.status).toBe(422);
      expect(codeOf(res.body)).toBe('UNMARK_REQUIRES_NOT_CLOSED');
    }
  });

  it('succeeds with the call a mark refusal advises: the clear it teaches names { reason }', async () => {
    const id = await issue(6, 'awaiting_release');
    expect((await mark(id, { target: 'main' })).status).toBe(200);
    expect((await mark(id, { target: 'main' })).status).toBe(200);
    const [advice] = await rows<{ body: string }>(sql`
      SELECT body FROM comments WHERE issue_id = ${id} ORDER BY created_at DESC LIMIT 1`);
    expect(advice?.body).toContain('`DELETE /api/issues/:id/merge` and `{ reason }`');
    expect((await unmark(id, { reason: 'the first stamp named the wrong round' })).status).toBe(
      200,
    );
    expect((await issueRow(id))?.merged_at).toBeNull();
  });
});
