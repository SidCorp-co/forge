/**
 * ISS-1632 (REQ-122 BC-2): a nudge carries only the delta since the master's last pass, and that holds
 * across a core restart. The lines a nudge was composed over are kept in `master_work_seen`; a fresh
 * process, with no memory of the sweep that composed the last nudge, still sends a delta.
 *
 * @direct-test-of packages/core/src/masters/work-lines-seen.ts
 * @direct-test-of packages/core/src/masters/owed.ts
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberWorkLines as remember } from '../../src/masters/work-lines-seen.js';
import {
  createTestIssue,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { pairTestBox } from '../helpers/paired-box.js';

let projectId = '';
let deviceId = '';

beforeEach(async () => {
  await truncateAll();
  const ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  deviceId = (await pairTestBox(projectId, { pairedBy: ownerId, actsAs: null })).deviceId;
  await import('../../src/index.js');
  await createTestIssue(projectId, ownerId, 1, {
    status: 'open',
    createdAt: new Date(Date.now() - 3_600_000),
  });
}, 120_000);

describe('the work a master last saw survives a restart (ISS-1632)', () => {
  it('a fresh process still sends a delta naming only what is new', async () => {
    const first = await (await import('../../src/masters/owed-compose.js')).readMasterWork(
      deviceId,
      projectId,
    );
    expect(first.work.nudge.length).toBeGreaterThan(1000);
    expect(first.added).toBeNull();
    // a read records nothing: the verdict does, so the test records as the verdict does
    await remember(projectId, first.work.digest, first.lines);

    const owner = (await createTestUser({ verified: true })).id;
    await createTestIssue(projectId, owner, 2, {
      status: 'open',
      createdAt: new Date(Date.now() - 3_600_000),
    });

    vi.resetModules();
    await import('../../src/index.js');
    const fresh = await import('../../src/masters/owed-compose.js');
    const next = await fresh.readMasterWork(deviceId, projectId, first.work.digest);
    expect(next.added).toBe(1);
    expect(next.work.nudge).toContain('the method you hold stands');
    expect(next.work.nudge.length).toBeLessThan(first.work.nudge.length / 2);
    expect(await remember(projectId, next.work.digest, next.lines)).toBeGreaterThanOrEqual(0);

    const again = await fresh.readMasterWork(deviceId, projectId, next.work.digest);
    expect(again.work.nudge).toBe('');
  });

  it('a digest core never composed is an unknown delta: the whole standing text', async () => {
    const read = await (await import('../../src/masters/owed-compose.js')).readMasterWork(
      deviceId,
      projectId,
      'never-composed',
    );
    expect(read.added).toBeNull();
    expect(read.work.nudge.length).toBeGreaterThan(1000);
  });
});
