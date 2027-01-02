/**
 * ISS-2276 c1-c3 (ISS-1305, adminhub-fe 1.24.0): a project releasing by promotion whose draft holds only
 * work landed outside git, which no promotion can carry, asked for a promotion change request and named
 * no act a record door took. The draft asks no promotion for such work and names its act, the holder's
 * close met in scope, after which the draft is settled; a roster holding a code issue still asks for the
 * promotion, naming only that issue. Against real Postgres.
 *
 * @direct-test-of packages/core/src/release-batch/promotion-standing.ts
 * @direct-test-of packages/core/src/release-batch/release-gates.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { draftReleaseIssueIds } from '../../src/release-batch/index.js';
import { api } from '../helpers/api.js';
import { closeWorld, settleOutbox, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  call,
  EXTERNAL,
  landedIssues,
  seedPromotionWorld,
  world,
} from '../helpers/promotion-world.js';

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
  resolveSourceHost: async () => ({
    provider: 'gitlab',
    fullName: 'acme/adminhub-fe',
    compare: async () => 'diverged',
    readChangeRequestChecks: async () => [],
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
  await seedPromotionWorld(EXTERNAL);
});

/** Its landing was a CMS change made live, no commit: the adminhub-fe 1.24.0 issue's shape. */
const outsideGit = (id: string) =>
  db.execute(sql`
    UPDATE issues SET merged_commit_sha = NULL, merged_paths = NULL,
                      merged_landing = 'banner set live on the production CMS'
     WHERE id = ${id}`);

const readiness = async () => JSON.stringify((await call('GET', '/release-readiness')).body);

describe('a promotion draft holding work landed outside git (ISS-2276 c1-c3)', () => {
  it('asks for no promotion and names the close met in scope, which settles the draft', async () => {
    const [only] = await landedIssues(['a'.repeat(40)]);
    const id = only as string;
    await outsideGit(id);

    const said = await readiness();
    expect(said).not.toContain('RELEASE_PROMOTION_MISSING');
    expect(said).toContain('RELEASE_OUTSIDE_GIT_CLOSE_OWED');
    expect(said).toContain('{\\"toStatus\\":\\"closed\\"}');

    const closed = await api(world.token, 'POST', `/api/issues/${id}/transition`, {
      toStatus: 'closed',
    });
    expect(closed.status, JSON.stringify(closed.body)).toBeLessThan(300);
    expect(await draftReleaseIssueIds(world.projectId)).not.toContain(id);
  });

  it('still asks for the promotion over a code issue beside it, naming only that issue', async () => {
    const [code, cms] = (await landedIssues()) as [string, string];
    await outsideGit(cms);

    const said = await readiness();
    expect(said).toContain('RELEASE_PROMOTION_MISSING');
    expect(said).toContain('nothing would ship 1 issue named here (`ISS-1`)');
    expect(said).toContain('RELEASE_OUTSIDE_GIT_CLOSE_OWED');
    expect(await draftReleaseIssueIds(world.projectId)).toContain(code);
  });
});
