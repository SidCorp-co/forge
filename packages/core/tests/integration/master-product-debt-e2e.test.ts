// ISS-2325 (REQ-117 BC-4): a voicing master is handed the product debt once a day while above zero.
// @direct-test-of packages/core/src/support/master-product-debt.ts
// @direct-test-of packages/core/src/masters/owed-product-debt.ts
// @direct-test-of packages/core/src/masters/work-lines.ts
// @direct-test-of packages/core/src/masters/owed-read.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { rememberWorkLines } from '../../src/masters/work-lines-seen.js';
import {
  createTestIssue,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { pairTestBox } from '../helpers/paired-box.js';

const LINE = "Your project's product debt is";

let projectId = '';
let deviceId = '';
let ownerId = '';

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  deviceId = (await pairTestBox(projectId, { pairedBy: ownerId, actsAs: null })).deviceId;
  await import('../../src/index.js');
}, 120_000);

afterEach(() => vi.useRealTimers());

async function voiceARoom(): Promise<void> {
  const connection = randomUUID();
  await db.execute(sql`
    INSERT INTO integration_connections (id, owner_type, owner_id, provider, active)
    VALUES (${connection}, 'user', ${ownerId}, 'rocketchat', true)`);
  await db.execute(sql`
    INSERT INTO integration_bindings (connection_id, project_id, provider, role, config, active)
    SELECT ${connection}, p.id, 'rocketchat', 'service',
           jsonb_build_object('rids', jsonb_build_array('R1'),
                              'masterVoice', jsonb_build_object('projects', jsonb_build_array(p.slug))),
           true
      FROM projects p WHERE p.id = ${projectId}`);
}

const unlinkedIssue = (seq: number) =>
  createTestIssue(projectId, ownerId, seq, { status: 'open', createdAt: new Date() });

const read = async (lastDigest: string | null = null) => {
  const { readMasterWork } = await import('../../src/masters/owed-compose.js');
  return readMasterWork(deviceId, projectId, lastDigest);
};

async function pass(lastDigest: string | null) {
  const got = await read(lastDigest);
  await rememberWorkLines(projectId, got.work.digest, got.lines);
  return got;
}

describe('a master that voices a room is handed the product debt daily (ISS-2325)', () => {
  it('once in a day, not on the next pass that day, and again the next day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T09:00:00Z'));
    await voiceARoom();
    await unlinkedIssue(1);
    const first = await pass(null);
    expect(first.work.nudge).toContain(`${LINE} 1,`);
    expect(first.work.nudge).toContain('guides/room-agent-record.md');

    vi.setSystemTime(new Date('2026-12-10T15:00:00Z'));
    await unlinkedIssue(2);
    const next = await pass(first.work.digest);
    expect(next.added).toBe(1);
    expect(next.work.nudge).not.toContain(LINE);

    vi.setSystemTime(new Date('2026-12-11T09:00:00Z'));
    const morrow = await pass(next.work.digest);
    expect(morrow.work.nudge).toContain(`${LINE} 2,`);
    expect(morrow.work.owed).toBeGreaterThan(0);
  });

  it('nothing at zero', async () => {
    await voiceARoom();
    const got = await read();
    expect(got.work.nudge).not.toContain(LINE);
    expect(got.lines.filter((l) => l.startsWith('product-debt:'))).toEqual([]);
  });

  it('nothing to a master that voices no room, whatever the debt', async () => {
    await unlinkedIssue(1);
    expect((await read()).work.nudge).not.toContain(LINE);
  });

  it('a judge reads the hand-off without a pass: GET …/masters/owed carries the line and names the list read', async () => {
    await voiceARoom();
    await unlinkedIssue(1);
    const { app } = await import('../../src/index.js');
    const { signUserToken } = await import('../../src/credentials/jwt.js');
    const res = await app.request(`/api/projects/${projectId}/masters/owed`, {
      headers: { Authorization: `Bearer ${await signUserToken(ownerId)}` },
    });
    expect(res.status).toBe(200);
    const owedLine = ((await res.json()) as { work: { owedLine: string } }).work.owedLine;
    expect(owedLine).toContain(`${LINE} 1,`);
    expect(owedLine).toContain('projects/<projectId>/product-debt');
  });
});
