/**
 * The owed line a judge reads (`readMasterOwedNow`) is a read: it composes what the master is owed and
 * leaves `master_work_seen`, which the verdict's retry age and delta read, as it found it. Only the verdict
 * (`judgeMaster`) records a digest.
 *
 * @direct-test-of packages/core/src/masters/owed-read.ts
 * @direct-test-of packages/core/src/masters/owed.ts
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  createTestIssue,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { pairTestBox } from '../helpers/paired-box.js';

let projectId = '';
let ownerId = '';

const seen = async () =>
  (await db.execute(
    sql`SELECT digest, first_seen_at FROM master_work_seen WHERE project_id = ${projectId}::uuid ORDER BY digest`,
  )) as unknown as { digest: string; first_seen_at: Date }[];

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await pairTestBox(projectId, { pairedBy: ownerId, actsAs: null });
  await import('../../src/index.js');
  await createTestIssue(projectId, ownerId, 1, {
    status: 'open',
    createdAt: new Date(Date.now() - 3_600_000),
  });
}, 120_000);

describe('reading the owed line', () => {
  it('records no digest, however many new ones the work composes into', async () => {
    const { readMasterOwedNow } = await import('../../src/masters/owed-read.js');
    const before = await seen();
    expect(before).toEqual([]);
    await readMasterOwedNow(projectId);
    expect(await seen()).toEqual(before);
    await createTestIssue(projectId, ownerId, 2, {
      status: 'open',
      createdAt: new Date(Date.now() - 3_600_000),
    });
    await readMasterOwedNow(projectId);
    expect(await seen()).toEqual(before);
  });
});
