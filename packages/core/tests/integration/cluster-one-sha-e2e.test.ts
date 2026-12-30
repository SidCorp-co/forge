/**
 * ISS-1637 criterion 4: a scope builder lands intertwined changes for several issues as ONE commit
 * whose subject ends in every key it carries, `(ISS-561, ISS-562, ISS-563)`, so a revert takes the
 * cluster. Planted through the app's own mark door against real Postgres and a repository that
 * vouches for the commit: each issue of the cluster is marked merged at that one sha, each mark is
 * the merge Forge observed (the subject declares the issue), and each issue keeps its own mark and
 * claim. A key left out of the subject is the caller's claim, not observed. The release roster
 * takes the same sha in cluster-one-sha-roster-e2e.test.ts.
 *
 * @direct-test-of packages/core/src/issues/merge-marker.ts
 * @direct-test-of packages/core/src/issues/merge-identity.ts
 * @direct-test-of packages/core/src/projects/commit-owners.ts
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { currentMarkClaims } from '../../src/issues/mark-trail.js';
import { api } from '../helpers/api.js';
import { closeWorld, settleOutbox, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestDevice } from '../helpers/factories.js';
import { BRANCH, issue, issueRow, seedWorld, world } from '../helpers/host-merge-world.js';
import { messages } from '../helpers/planted-gitlab-merges.js';
import { boxToken } from '../helpers/preview-world.js';

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => {
  const planted = await import('../helpers/planted-gitlab-merges.js');
  return {
    ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
    resolveSourceHost: async () => planted.plantedRepository(),
    sourceHostForBinding: async () => planted.plantedSourceHost(),
  };
});

const CLUSTER = 'd1c7a5e0'.repeat(5);

beforeAll(async () => {
  testEnv();
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('one commit for a cluster of issues', () => {
  it('is the observed merge of every issue its subject carries, each keeping its own mark and claim', async () => {
    await settleOutbox();
    await seedWorld(null);
    const box = await boxToken(world.ownerId, await createTestDevice(world.ownerId));
    messages.set(
      CLUSTER,
      'fix(execution): a resumed builder binds its run, and the scope names it (ISS-561, ISS-562, ISS-563)',
    );
    const ids = [
      await issue(561, 'in_progress'),
      await issue(562, 'in_progress'),
      await issue(563, 'in_progress'),
    ];
    const left = await issue(564, 'in_progress');

    for (const id of ids) {
      const res = await api(box, 'POST', `/api/issues/${id}/merge`, {
        commit: CLUSTER,
        target: BRANCH,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.action).toBe('merged');
      expect(res.body.mark, JSON.stringify(res.body)).toBe('observed');
      expect((await issueRow(id))?.merged_commit_sha).toBe(CLUSTER);
    }
    const claims = await currentMarkClaims(ids);
    for (const id of ids) expect(claims.get(id)).toBe(CLUSTER);

    // an issue the subject does not carry is not taken into the cluster by the shared sha: the commit
    // declares other issues and holds none of its landing, so the mark is refused (ISS-2093 c8)
    const stray = await api(box, 'POST', `/api/issues/${left}/merge`, {
      commit: CLUSTER,
      target: BRANCH,
    });
    expect(stray.status, JSON.stringify(stray.body)).toBe(422);
    const strayRow = await issueRow(left);
    expect([strayRow?.merged_at ?? null, strayRow?.merged_commit_sha ?? null]).toEqual([
      null,
      null,
    ]);
    expect(JSON.stringify(stray.body)).toContain('COMMIT_NOT_THIS_ISSUE');
  });
});
