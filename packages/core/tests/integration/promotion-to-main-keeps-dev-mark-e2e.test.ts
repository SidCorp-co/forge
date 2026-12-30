/**
 * ISS-2093 c31 (judge J36a, 2026-12-30): on forge, whose work lands on `dev`, ISS-2093 landed on dev
 * and was later carried to `main` by PR #1257. A mark naming its dev landing was observed back to
 * #1257's merge on main, which dev's history does not hold, so every verdict at a dev build was
 * refused VERDICT_COMMIT_OFF_LANDING. The mark route read every merged request linking the issue,
 * whatever branch it merged into (`merge-identity.ts:identifiedMergeForIssue` with no base). Planted
 * here: an issue landed on the landing branch, then carried by a request merged into `main`; its
 * mark stays on the landing branch, and a verdict at a later build there holding it is taken.
 *
 * @direct-test-of packages/core/src/issues/merge-identity.ts
 * @direct-test-of packages/core/src/issues/merge-marker.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { applyPullRequestEvent } from '../../src/integrations/source-host/projection.js';
import type { AncestrySource } from '../../src/release-batch/ancestry-source.js';
import { api } from '../helpers/api.js';
import { closeWorld, settleOutbox, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  BRANCH,
  hostMerged,
  issue,
  issueRow,
  mergeRequest,
  seedWorld,
  stampObserved,
  world,
} from '../helpers/host-merge-world.js';
import { messages } from '../helpers/planted-gitlab-merges.js';

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => {
  const planted = await import('../helpers/planted-gitlab-merges.js');
  return {
    ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
    resolveSourceHost: async () => planted.plantedRepository(),
    sourceHostForBinding: async () => planted.plantedSourceHost(),
  };
});

const OWN = '98735fa6c77dcaeb4a9849cb08f192a0dcf6c773';
const DIRECT = '5e1d0b7a9c3f4e2d8b6a1c0f9e8d7c6b5a4f3e2d';
const ON_MAIN = '17ad575fa4c2b1e0d9f8e7d6c5b4a3f2e1d0c9b8';
const LATER = 'b'.repeat(40);
const MAIN = 'main';

// the landing branch's later build holds either landing; main's pick is on another line
const HOLDS = new Set([`${OWN}@${LATER}`, `${DIRECT}@${LATER}`]);

vi.mock('../../src/release-batch/ancestry-source.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/release-batch/ancestry-source.js')>()),
  ancestrySourceFor: async (): Promise<AncestrySource> => ({
    kind: 'box',
    why: 'the planted box',
    reader: {
      async ask(pairs) {
        return new Map(
          pairs.map((p) => {
            const key = `${p.commit}@${p.release}`;
            return [key, HOLDS.has(key)];
          }),
        );
      },
      witness: () => ({ via: 'source-host' }),
    },
  }),
}));

beforeAll(async () => {
  testEnv();
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await settleOutbox();
  await seedWorld({ approval: { required: true } });
});

/** The same work carried to `main` by its own request, linking the issue, merged after the landing. */
async function carriedToMain(seq: number): Promise<void> {
  await applyPullRequestEvent(
    { projectId: world.projectId, bindingId: world.bindingId, host: 'gitlab' },
    {
      action: 'open',
      pull_request: {
        number: 1257,
        title: 'Carry the landed work to main',
        body: `Carries ISS-${seq} to main.`,
        html_url: 'https://gitlab.com/acme/canawan-api/-/merge_requests/1257',
        state: 'open',
        head: { ref: `carry/iss-${seq}`, sha: 'c1'.repeat(20) },
        base: { ref: MAIN, sha: 'e'.repeat(40) },
        updated_at: new Date().toISOString(),
      },
      repository: { full_name: 'acme/canawan-api' },
    },
  );
  messages.set(
    ON_MAIN,
    `Merge branch 'carry/iss-${seq}' into '${MAIN}'\n\nCarry the landed work to main\n\nSee merge request acme/canawan-api!1257`,
  );
  await db.execute(sql`
    UPDATE repo_pull_requests SET state = 'merged', merge_commit_sha = ${ON_MAIN},
           merged_at = now() + interval '1 hour'
     WHERE project_id = ${world.projectId} AND number = 1257`);
  await settleOutbox();
}

const unmark = (id: string) =>
  api(world.token, 'DELETE', `/api/issues/${id}/merge`, { reason: 'the mark sits on main' });

const verdictAt = (id: string, commit: string) =>
  api(world.token, 'POST', `/api/issues/${id}/verdicts`, {
    criterion: 1,
    verdict: 'pass',
    reason: 'the build the testing environment serves holds the landing',
    identity: { kind: 'commit', sha: commit },
    evidence: ['https://forge.example.test/judge/J36a'],
  });

describe('a landing on the landing branch survives its carry to main (ISS-2093 c31)', () => {
  it('re-marks at its own request’s merge on the landing branch, never at main’s, and takes a later build', async () => {
    const id = await issue(23, 'awaiting_release');
    await mergeRequest(5017, 'fix/writer-keeps-column-iss-23', 'a6'.repeat(20), null);
    await hostMerged(5017, 'fix/writer-keeps-column-iss-23', OWN, '2026-12-29T06:45:31.222Z');
    await stampObserved(id, OWN, '2026-12-29T06:45:31.222Z');
    await carriedToMain(23);

    expect((await unmark(id)).status).toBe(200);
    const mark = await api(world.token, 'POST', `/api/issues/${id}/merge`, {
      target: BRANCH,
      commit: OWN,
    });

    expect(mark.status, JSON.stringify(mark.body)).toBe(200);
    expect(await issueRow(id)).toMatchObject({ merged_commit_sha: OWN, merged_target: BRANCH });
    const v = await verdictAt(id, LATER);
    expect(v.status, JSON.stringify(v.body)).toBe(201);
  });

  it('keeps a mark the master names at a commit pushed straight to the landing branch', async () => {
    const id = await issue(24, 'awaiting_release');
    messages.set(DIRECT, 'fix(release): the writer keeps the column (ISS-24)');
    await carriedToMain(24);

    const mark = await api(world.token, 'POST', `/api/issues/${id}/merge`, {
      target: BRANCH,
      commit: DIRECT,
    });

    expect(mark.status, JSON.stringify(mark.body)).toBe(200);
    expect(await issueRow(id)).toMatchObject({ merged_commit_sha: DIRECT, merged_target: BRANCH });
    const v = await verdictAt(id, LATER);
    expect(v.status, JSON.stringify(v.body)).toBe(201);
  });
});
