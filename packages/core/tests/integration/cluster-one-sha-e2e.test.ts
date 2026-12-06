/**
 * ISS-1637 criterion 4: a scope builder lands intertwined changes for several issues as one commit,
 * so the mark and the release roster take ONE sha for several issues. Planted through the app's own
 * mark door against real Postgres: three issues of one cluster are each marked merged at the same
 * whole sha, and each keeps its own mark and claim. The release roster takes the same sha in
 * cluster-one-sha-roster-e2e.test.ts. A refusal of the second or
 * third mark for want of a sha it shares would fail here by name.
 *
 * @direct-test-of packages/core/src/issues/merge-marker.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentMarkClaims } from '../../src/issues/mark-trail.js';
import {
  closeWorld,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import { createTestDevice, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { boxToken } from '../helpers/preview-world.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const CLUSTER_SHA = 'd1'.repeat(20);
const LIVE = { live: { tier: 'production' as const, deployment: { mode: 'external' as const } } };

let projectId = '';
let ownerId = '';
let box: (method: string, path: string, body?: unknown) => Promise<Reply>;

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await seedProjectDocument(projectId, ownerId, { environments: LIVE, defaultBranch: 'dev' });
  const device = await createTestDevice(ownerId);
  const call = requester(app, { box: await boxToken(ownerId, device) });
  box = (method, path, body) => call('box', method, path, body);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

let seq = 1700;
async function issue(): Promise<string> {
  const id = randomUUID();
  seq += 1;
  await rows(sql`
    INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id)
    VALUES (${id}, ${projectId}, ${seq}, ${`cluster ${seq}`}, 'in_progress', ${ownerId})`);
  return id;
}

describe('one commit for a cluster of issues', () => {
  it('is marked merged on every issue it carries, each keeping its own mark and claim', async () => {
    const ids = [await issue(), await issue(), await issue()];
    for (const id of ids) {
      const marked = ok(
        await box('POST', `/api/issues/${id}/merge`, { target: 'dev', commit: CLUSTER_SHA }),
      );
      expect(marked.action).toBe('merged');
    }
    const claims = await currentMarkClaims(ids);
    for (const id of ids) expect(claims.get(id)).toBe(CLUSTER_SHA);
    const merged = await rows<{ id: string; merged_at: unknown; merged_commit_sha: string | null }>(
      sql`SELECT id, merged_at, merged_commit_sha FROM issues WHERE id IN ${ids}`,
    );
    expect(merged).toHaveLength(3);
    for (const m of merged) expect(m.merged_at).not.toBeNull();
  });
});
