/**
 * A deploy that breaks opens an urgent hotfix at once and undoes nothing (ISS-1638, REQ-122 BC-12): the
 * issue is `critical`, so it ranks first in the dispatch order, a break read twice files it once, and a
 * run with no rostered issue to author it is refused by name rather than the break being dropped.
 *
 * @direct-test-of packages/core/src/release-batch/deploy-break-hotfix.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestRunSession,
  createTestUser,
  rows,
} from '../helpers/factories.js';

let userId = '';
let projectId = '';
let runId = '';
let hotfix: typeof import('../../src/release-batch/deploy-break-hotfix.js');

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  hotfix = await import('../../src/release-batch/deploy-break-hotfix.js');
  await startQueue();
  userId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(userId)).id;
  await addProjectMember(projectId, userId, 'admin');
  runId = await createTestRunSession(projectId, await createTestDevice(userId), new Date(), null);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('a broken deploy opens its hotfix', () => {
  it('refuses by name where no issue is rostered on the run to author it', async () => {
    await expect(
      hotfix.openDeployBreakHotfixForRun(runId, 'production', 'health 503'),
    ).rejects.toThrow(/no issue is rostered/);
  });

  it('files one critical issue, and the same break again finds it', async () => {
    const roster = await createTestIssue(projectId, userId, 900, {
      status: 'awaiting_release',
      createdAt: new Date(),
      mergedAt: new Date(),
    });
    await rows(sql`UPDATE issues SET release_batch_run_id = ${runId} WHERE id = ${roster.id}`);
    const first = await hotfix.openDeployBreakHotfixForRun(runId, 'production', 'health 503');
    expect(first.filed).toBe(true);
    const [row] = await rows<{ priority: string; title: string; status: string }>(
      sql`SELECT priority, title, status FROM issues WHERE id = ${first.issueId}`,
    );
    expect(row?.priority).toBe('critical');
    expect(row?.title).toContain('Repair forward');
    expect(row?.status).not.toBe('closed');
    const again = await hotfix.openDeployBreakHotfixForRun(runId, 'production', 'health 503');
    expect(again).toEqual({ issueId: first.issueId, filed: false });
  });
});
