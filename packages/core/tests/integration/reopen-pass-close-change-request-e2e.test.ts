/**
 * ISS-2093 c10 on a project that releases through change requests: the reopen cleared the merge mark
 * (REQ-63 BC-3), nothing new landed, and the close on the reopened round's passes writes the host's
 * merge back instead of being refused for having none.
 *
 * @direct-test-of packages/core/src/issues/reopen-close.ts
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
  world,
} from '../helpers/host-merge-world.js';

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => {
  const planted = await import('../helpers/planted-gitlab-merges.js');
  return {
    ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
    resolveSourceHost: async () => planted.plantedRepository(),
    sourceHostForBinding: async () => planted.plantedSourceHost(),
  };
});

const MERGE = '3d'.repeat(20);
const BUILD = '4c'.repeat(20);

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

async function reopenedWithClearedMark(): Promise<string> {
  const id = await issue(1, 'reopen');
  await mergeRequest(10, 'feat/iss-1-field', 'a1'.repeat(20), null);
  await hostMerged(10, 'feat/iss-1-field', MERGE, '2026-10-23T09:00:00Z');
  await rows(sql`
    INSERT INTO issue_criteria (issue_id, n, statement, position) VALUES (${id}, 1, 'the field is listed', 0)`);
  await rows(sql`
    INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source, created_at)
    VALUES ('issue', ${id}, 'closed', 'reopen', 'system', 'agent', 'fixture', clock_timestamp())`);
  return id;
}

const close = (id: string) =>
  api(world.token, 'POST', `/api/issues/${id}/transition`, { toStatus: 'closed' });

describe('ISS-2093 c10 a change-request project closes a reopened issue on its passes', () => {
  it('writes the host merge the reopen cleared back and closes', async () => {
    const id = await reopenedWithClearedMark();
    await rows(sql`
      INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency, identity_kind, commit_sha)
      SELECT id, issue_id, 'pass', 'read on the running build', 'agent', 'commit', ${BUILD} FROM issue_criteria WHERE issue_id = ${id}`);
    const r = await close(id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const row = await issueRow(id);
    expect(row?.status).toBe('closed');
    expect(row?.merged_commit_sha).toBe(MERGE);
    expect(row?.merged_target).toBe(BRANCH);
  });

  it('writes nothing back while a criterion holds no pass', async () => {
    const id = await reopenedWithClearedMark();
    const r = await close(id);
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(JSON.stringify(r.body)).toContain('criterion 1: it has no verdict since the reopen');
    expect((await issueRow(id))?.merged_at).toBeNull();
  });
});
