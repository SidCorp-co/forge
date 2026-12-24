/**
 * ISS-1854. The rescue cap counts run sessions since the issue last moved on, and a passing merge
 * check on that issue is a move on too (a slice landed, the status stays). A failed check, or a
 * passing one on another issue, clears nothing; three sessions after the check still park it.
 */

// @direct-test-of packages/core/src/pipeline/autonomous-rescue-cap.ts

import { randomUUID } from 'node:crypto';
import { RUN_ISSUES_METADATA_KEY } from '@forge/contracts/agent-sessions';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { writeCoreRecord } from '../../src/issues/record-events/store.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';

let projectId = '';
let ownerId = '';
let deviceId = '';
let seq = 1900;

beforeAll(async () => {
  testEnv();
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  deviceId = await createTestDevice(ownerId);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

async function session(issueKey: string, created: Date): Promise<void> {
  const runId = randomUUID();
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, finished_at, metadata)
    VALUES (${runId}, ${projectId}, 'system', 'completed', now(), now(),
            ${JSON.stringify({ [RUN_ISSUES_METADATA_KEY]: [issueKey] })}::jsonb)`);
  await db.execute(sql`
    INSERT INTO agent_sessions (project_id, device_id, pipeline_run_id, kind, status, started_at, created_at)
    VALUES (${projectId}, ${deviceId}, ${runId}, 'run_session', 'completed', ${sqlTimestamp(created)}, ${sqlTimestamp(created)})`);
}

async function mergeCheck(issueId: string, result: 'pass' | 'fail', at: Date): Promise<void> {
  const record = await db.transaction((tx) =>
    writeCoreRecord(tx, {
      issueId,
      actor: { type: 'user', id: ownerId, agency: 'human' },
      kind: 'verification',
      fields: [
        { key: 'lead', value: `Merge check ${result}ed` },
        { key: 'check', value: 'merge' },
        { key: 'result', value: result },
        { key: 'head', value: 'a'.repeat(40) },
      ],
    }),
  );
  await db.execute(
    sql`UPDATE activity_log SET created_at = ${sqlTimestamp(at)} WHERE id = ${record.id}`,
  );
}

async function capOf(issue: { id: string }) {
  const { checkAutonomousRescueCap } = await import('../../src/pipeline/autonomous-rescue-cap.js');
  return checkAutonomousRescueCap({
    projectId,
    issueId: issue.id,
    status: 'open',
    reopenCount: 0,
  });
}

async function fresh() {
  seq += 1;
  return createTestIssue(projectId, ownerId, seq, {
    status: 'open',
    createdAt: minutesAgo(600),
  });
}

describe('ISS-1854: a passing merge check resets the rescue cap count', () => {
  it('six slices, each with a passing check after its session, never park the issue', async () => {
    const issue = await fresh();
    for (let slice = 0; slice < 6; slice++) {
      const t = 500 - slice * 60;
      await session(issue.key, minutesAgo(t));
      await mergeCheck(issue.id, 'pass', minutesAgo(t - 10));
      expect(await capOf(issue), `slice ${slice + 1}`).toEqual({ capped: false });
    }
    const [row] = await rows<{ status: string }>(
      sql`SELECT status FROM issues WHERE id = ${issue.id}`,
    );
    expect(row?.status).toBe('open');
  });

  it('a delivering session that ended after the check is not charged', async () => {
    const issue = await fresh();
    await session(issue.key, minutesAgo(300));
    await session(issue.key, minutesAgo(290));
    await session(issue.key, minutesAgo(280));
    await mergeCheck(issue.id, 'pass', minutesAgo(100));
    expect(await capOf(issue)).toEqual({ capped: false });
  });

  it('three sessions started after the check still park it', async () => {
    const issue = await fresh();
    await session(issue.key, minutesAgo(300));
    await mergeCheck(issue.id, 'pass', minutesAgo(200));
    for (const t of [100, 90, 80]) await session(issue.key, minutesAgo(t));
    expect(await capOf(issue)).toEqual({ capped: true });
  });

  it('a failed check on the issue clears nothing', async () => {
    const issue = await fresh();
    for (const t of [300, 290, 280]) await session(issue.key, minutesAgo(t));
    await mergeCheck(issue.id, 'fail', minutesAgo(100));
    expect(await capOf(issue)).toEqual({ capped: true });
  });

  it('a passing check on another issue clears nothing', async () => {
    const issue = await fresh();
    const other = await fresh();
    for (const t of [300, 290, 280]) await session(issue.key, minutesAgo(t));
    await mergeCheck(other.id, 'pass', minutesAgo(100));
    expect(await capOf(issue)).toEqual({ capped: true });
  });

  it('ISS-649: a landing mark spends the issue — sessions before and after it never park it', async () => {
    const issue = await fresh();
    for (const t of [300, 290, 280, 100, 90, 80]) await session(issue.key, minutesAgo(t));
    await db.execute(
      sql`UPDATE issues SET merged_at = ${sqlTimestamp(minutesAgo(200))} WHERE id = ${issue.id}`,
    );
    expect(await capOf(issue)).toEqual({ capped: false });
    const [row] = await rows<{ status: string }>(
      sql`SELECT status FROM issues WHERE id = ${issue.id}`,
    );
    expect(row?.status).toBe('open');
  });

  it('ISS-649: a park names its act, its trigger and what lifts it in the transition reason', async () => {
    const issue = await fresh();
    for (const t of [300, 290, 280]) await session(issue.key, minutesAgo(t));
    expect(await capOf(issue)).toEqual({ capped: true });
    const [k] = await rows<{ reason: string | null }>(
      sql`SELECT reason FROM kernel_transitions WHERE entity = 'issue' AND entity_id = ${issue.id} AND to_status = 'on_hold' ORDER BY created_at DESC LIMIT 1`,
    );
    expect(k?.reason).toMatch(/rescue cap/);
    expect(k?.reason).toMatch(/lift it by moving the issue back to `open`/);
  });
});
