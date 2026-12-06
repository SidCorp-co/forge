/**
 * ISS-1637 criterion 4, the release half: issues of one cluster landed as ONE commit are cut as one
 * release batch, each on the roster and claimed by the run, none refused for sharing the sha.
 *
 * @direct-test-of packages/core/src/release-batch/create.ts
 * @direct-test-of packages/core/src/release-batch/claim-conflicts.ts
 * @direct-test-of packages/core/src/issues/release-claim.ts
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { createTestProject, createTestUser, rows, truncateAll } from '../helpers/factories.js';
import { declareProductionDocument, releaseWorld } from '../helpers/release-world.js';

const CLUSTER = 'e7'.repeat(20);

let projectId: string;
let ownerId: string;
let token: string;
const fx = releaseWorld(() => ({ projectId, ownerId }));

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
  await fx.seedReleaseRunner();
  const bindingId = await fx.declareProduction({}, 'none');
  await declareProductionDocument({ projectId, ownerId, bindingId, probes: 'none' });
});

describe('a release batch of issues landed as one commit', () => {
  it('rosters each issue once at the shared sha', async () => {
    const ids: string[] = [];
    for (let n = 0; n < 3; n += 1) {
      const id = await fx.insertIssue();
      await db.execute(sql`
        UPDATE issues SET merged_commit_sha = ${CLUSTER}, merged_at = now() - make_interval(mins => ${30 - n})
         WHERE id = ${id}`);
      ids.push(id);
    }
    const r = await api(token, 'POST', `/api/projects/${projectId}/release-batches`, {
      issueIds: ids,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const claimed = await rows<{ id: string }>(
      sql`SELECT id FROM issues WHERE release_batch_run_id = ${String(r.body.runId)}`,
    );
    expect(claimed.map((c) => c.id).sort()).toEqual([...ids].sort());
  });
});
