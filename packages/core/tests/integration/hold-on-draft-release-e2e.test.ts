/**
 * ISS-2283 c144 (FB-1921): gwork's landed rows held on `0.90.0 shipped or aborted or 2027-01-06` read silent
 * and "yours to move now", as a version was looked up among release runs only and the draft 0.90.0 had none.
 *
 * @direct-test-of packages/core/src/release-batch/draft-version.ts
 * @direct-test-of packages/core/src/masters/hold-watch.ts
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { heldOnReadableEvents } from '../../src/masters/hold-watch.js';
import { draftedVersion, releasesNamed } from '../../src/release-batch/draft-version.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';

let projectId = '';
let draft = '';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const owner = await createTestUser({ verified: true });
  projectId = (await createTestProject(owner.id)).id;
  await createTestIssue(projectId, owner.id, 1, {
    status: 'awaiting_release',
    createdAt: new Date(),
    mergedAt: new Date(Date.now() - 13 * 3_600_000),
  });
  draft = String(await draftedVersion(projectId));
}, 120_000);
afterAll(closeWorld);

describe('a hold on the draft release counts while it is the draft', () => {
  it('reads the draft version open though no run has it, and a version neither run nor drafted as nothing', async () => {
    expect(draft).toMatch(/^\d+\.\d+\.\d+/);
    expect(await releasesNamed(projectId, [draft, '9.99.0'])).toEqual([
      { version: draft, state: 'draft', open: true },
    ]);
  });

  it('keeps a landed row held on `<draft> shipped or aborted or <a date to come>` off the silent list', async () => {
    const held = new Map([
      ['on-draft', `${draft} shipped or aborted or 2099-01-06`],
      ['on-none', '9.99.0 shipped or aborted or 2099-01-06'],
    ]);
    expect([...(await heldOnReadableEvents(projectId, held))]).toEqual(['on-draft']);
  });
});
