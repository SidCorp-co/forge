// @direct-test-of packages/core/src/masters/passed-over.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { readPassedOver } from '../../src/masters/passed-over.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

const at = (hhmm: string) => new Date(`2026-12-08T${hhmm}:00Z`);
let projectId = '';
let ownerId = '';
let master = '';
let seq = 0;

beforeAll(async () => {
  testEnv();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  const box = await createTestDevice(ownerId);
  master = randomUUID();
  const runId = randomUUID();
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, created_at)
    VALUES (${runId}, ${projectId}, 'system', 'running', ${at('09:00').toISOString()})
  `);
  await db.execute(sql`
    INSERT INTO agent_sessions (id, project_id, device_id, pipeline_run_id, kind, status)
    VALUES (${master}, ${projectId}, ${box}, ${runId}, 'master', 'running')
  `);
  await db.execute(sql`
    INSERT INTO master_passes (project_id, master_session_id, verb, started_at, ended_at, close_reason, dispatched)
    VALUES (${projectId}, ${master}, 'dispatch', ${at('20:00').toISOString()},
            ${at('20:00').toISOString()}, 'turn_ended', ARRAY[]::text[])
  `);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

async function highIssue() {
  seq += 1;
  const made = await createTestIssue(projectId, ownerId, seq, {
    status: 'open',
    priority: 'high',
    createdAt: at('10:00'),
  });
  return { ...made, issueId: made.id, priority: 'high' };
}

async function decide(issueId: string, when: Date) {
  await db.execute(sql`
    INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload, created_at)
    VALUES (${issueId}, 'user', ${ownerId}, 'human', 'record.decision',
            ${JSON.stringify({ fields: [{ key: 'why', value: 'held for the next batch' }] })}::jsonb,
            ${when.toISOString()})
  `);
}

const named = async (row: { issueId: string; priority: string }) =>
  (await readPassedOver(projectId, [row])).map((a) => a.issueId);

describe('ISS-2284 c75: readPassedOver reads since the issue became ready', () => {
  it('does not name an issue an earlier session declared a run over', async () => {
    const issue = await highIssue();
    await db.execute(sql`
      INSERT INTO pipeline_runs (project_id, kind, status, created_at, started_at, metadata)
      VALUES (${projectId}, 'system', 'running', ${at('11:00').toISOString()},
              ${at('11:00').toISOString()}, ${JSON.stringify({ runGroup: [issue.key] })}::jsonb)
    `);
    expect(await named(issue)).toEqual([]);
  });

  it('does not name an issue decided on by a pass before the last', async () => {
    const issue = await highIssue();
    await decide(issue.id, at('11:00'));
    expect(await named(issue)).toEqual([]);
  });

  it('names an issue nothing was declared or decided on', async () => {
    const issue = await highIssue();
    expect(await named(issue)).toEqual([issue.id]);
  });
});
