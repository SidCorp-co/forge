/**
 * ISS-2264 (FB-1393, gwork): gwork promotes from a branch cut per release, `release/<version>`, into
 * production (0.87.0 through #526); the hotfix 0.87.1 came from `release/0.87.1`. A promotion took only
 * a request from its `from` branch, and `release/<version>` was refused as a branch name, so the cut
 * named #566 and was refused RELEASE_PROMOTION_MISSING. A project names the shape as
 * `requestFrom`, and then only a request from a branch of that shape is the promotion.
 *
 * @direct-test-of packages/core/src/release-batch/promotion-standing.ts
 * @direct-test-of packages/core/src/release-batch/promotion-release.ts
 * @direct-test-of packages/core/src/project-config/schema.ts
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectDocumentSchema } from '../../src/project-config/schema.js';
import { closeWorld, settleOutbox, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  call,
  codeOf,
  EXTERNAL,
  HEAD,
  landedIssues,
  PROD,
  promotionRequest,
  STG,
  seedPromotionWorld,
} from '../helpers/promotion-world.js';

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
  resolveSourceHost: async () => ({
    provider: 'github',
    fullName: 'acme/gwork',
    compare: async () => 'diverged',
    readChangeRequestChecks: async () => [],
  }),
}));

const HOTFIX = 'release/0.87.1';
const HOTFIX_HEAD = 'a7'.repeat(20);

beforeAll(async () => {
  testEnv();
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await settleOutbox();
  await seedPromotionWorld(
    EXTERNAL,
    { verdictsRequired: false },
    { requestFrom: 'release/<version>' },
  );
});

describe('a promotion from a release branch per version (gwork release/0.87.1)', () => {
  it('names the request from release/0.87.1 on the draft and cuts the release from it', async () => {
    const ids = await landedIssues();
    await promotionRequest(566, HOTFIX_HEAD, HOTFIX);
    const read = await call('GET', '/releases/0.1.0');
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const draft = read.body.release as { promotion: { label: string; from: string } | null };
    expect(draft.promotion).toMatchObject({ label: '!566', from: HOTFIX });
    const cut = await call('POST', '/release-batches', {
      issueIds: ids,
      promotion: { request: 566 },
    });
    expect(cut.status, JSON.stringify(cut.body)).toBe(201);
  });

  it('refuses a request from any other branch by name, naming the accepted shape', async () => {
    const ids = await landedIssues();
    await promotionRequest(566, HOTFIX_HEAD, HOTFIX);
    await promotionRequest(570, HEAD, STG);
    const cut = await call('POST', '/release-batches', {
      issueIds: ids,
      promotion: { request: 570 },
    });
    expect(cut.status, JSON.stringify(cut.body)).toBe(422);
    expect(codeOf(cut.body)).toBe('RELEASE_PROMOTION_REQUEST_UNKNOWN');
    const said = JSON.stringify(cut.body);
    expect(said).toContain('a branch named `release/<version>`');
    expect(said).toContain(`from \`${STG}\`, which is not a branch named`);
  });

  it('refuses `release/<version>` as a promotion source, pointing at requestFrom', () => {
    const doc = {
      promotions: [{ from: 'release/<version>', to: PROD, via: 'merge' }],
    };
    const parsed = projectDocumentSchema.shape.promotions.safeParse(doc.promotions);
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error?.issues)).toContain('requestFrom');
  });
});
