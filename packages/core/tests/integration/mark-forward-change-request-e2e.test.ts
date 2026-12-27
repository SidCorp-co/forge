/**
 * @direct-test-of packages/core/src/issues/merge-marker.ts
 * @direct-test-of packages/core/src/issues/mark-forward.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  BRANCH,
  hostMerged,
  issue,
  issueRow,
  mergeRequest,
  rows,
  seedWorld,
  stampObserved,
  world,
} from '../helpers/host-merge-world.js';
import { contains } from '../helpers/planted-gitlab-merges.js';

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => {
  const planted = await import('../helpers/planted-gitlab-merges.js');
  return {
    ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
    resolveSourceHost: async () => planted.plantedRepository(),
    sourceHostForBinding: async () => planted.plantedSourceHost(),
  };
});

const FIRST = '1f'.repeat(20);
const LATER = '2e'.repeat(20);

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await seedWorld({ approval: { required: true }, changeRequests: true });
});

async function twiceLanded(): Promise<string> {
  const id = await issue(1, 'awaiting_release');
  await mergeRequest(10, 'feat/iss-1-first', 'a1'.repeat(20), null);
  await hostMerged(10, 'feat/iss-1-first', FIRST, '2026-10-23T09:00:00Z');
  await stampObserved(id, FIRST, '2026-10-23T09:00:00Z');
  await mergeRequest(11, 'fix/iss-1-second', 'b2'.repeat(20), null);
  await hostMerged(11, 'fix/iss-1-second', LATER, '2026-10-24T09:00:00Z');
  return id;
}

const markLater = (id: string) =>
  api(world.token, 'POST', `/api/issues/${id}/merge`, { commit: LATER, target: BRANCH });

describe('ISS-2281 a later change request delivering a marked issue moves the mark forward', () => {
  it('moves it to the descending merge and keeps the earlier one on the history', async () => {
    const id = await twiceLanded();
    contains.set(LATER, new Set([FIRST]));
    const r = await markLater(id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as { action: string }).action).toBe('merged');
    expect((await issueRow(id))?.merged_commit_sha).toBe(LATER);
    const kept = await rows<{ payload: { from: { mergedCommitSha: string } } }>(sql`
      SELECT payload FROM activity_log WHERE issue_id = ${id} AND action = 'issue.mergeForwarded'`);
    expect(kept.map((k) => k.payload.from.mergedCommitSha)).toEqual([FIRST]);
  });

  it('marked again once forwarded, answers already_merged and writes nothing', async () => {
    const id = await twiceLanded();
    contains.set(LATER, new Set([FIRST]));
    await markLater(id);
    const r = await markLater(id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as { action: string }).action).toBe('already_merged');
    expect((await issueRow(id))?.merged_commit_sha).toBe(LATER);
  });
});
