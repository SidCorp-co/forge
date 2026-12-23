/**
 * ISS-2094 criterion 16 (owner, 2026-12-23): a run's row read `run: ISS-1994+ISS-1995+...`. The runs
 * list and the sessions index now serve each issue a run carries with its title and its parent's: the
 * issue a parent link, its drop or a comment says its work went into. What names no issue of the same
 * project, or only mentions one, is no parent.
 *
 * @direct-test-of packages/core/src/lib/run-work.ts
 * @direct-test-of packages/core/src/agent-sessions/session-work.ts
 * @direct-test-of packages/core/src/agent-sessions/read.ts
 * @direct-test-of packages/core/src/runs/facts-read.ts
 * @direct-test-of packages/core/src/runs/facts.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { insertOneShotRun } from '../../src/pipeline/index.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestDevice,
  createTestIssue,
  createTestUser,
} from '../helpers/factories.js';
import { projectBuiltFrom } from '../helpers/pattern-world.js';

let projectId = '';
let person = '';
let deviceId = '';
let userId = '';
const ids = new Map<number, string>();
const id = (seq: number) => String(ids.get(seq));

async function comment(seq: number, body: string): Promise<void> {
  const res = await api(person, 'POST', `/api/issues/${id(seq)}/comments`, { body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

/** A run its box declared over `seqs`, titled as the box titles it, with its session. */
async function runOver(seqs: number[], more: Record<string, unknown> = {}): Promise<string> {
  const keys = seqs.map((n) => `ISS-${n}`);
  const run = await insertOneShotRun(db as never, {
    projectId,
    kind: 'system',
    metadata: { type: 'run_session', deviceId, runGroup: keys, runIssues: [], ...more },
  });
  const name = keys.join('+') || String(more.runRequirement);
  await db.execute(sql`
    INSERT INTO agent_sessions (id, project_id, device_id, pipeline_run_id, title, kind, status, started_at, last_heartbeat_at, metadata)
    VALUES (${randomUUID()}, ${projectId}, ${deviceId}, ${run.id}, ${`run: ${name}`}, 'run_session', 'running', now(), now(),
            ${JSON.stringify({ terminalName: name })}::jsonb)`);
  return run.id;
}

async function live(): Promise<Map<string, Doc>> {
  const res = await api(person, 'GET', `/api/projects/${projectId}/runs/standing?scope=live`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return new Map((res.body.items as Doc[]).map((r) => [String(r.id), r]));
}

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const admin = await createTestUser({ verified: true });
  userId = admin.id;
  projectId = await projectBuiltFrom(admin.id, null);
  await addProjectMember(projectId, admin.id, 'admin');
  deviceId = await createTestDevice(admin.id);
  person = await userToken(admin.id);
  for (let seq = 1; seq <= 9; seq += 1) {
    const issue = await createTestIssue(projectId, userId, seq, {
      status: 'open',
      createdAt: new Date(),
    });
    ids.set(seq, issue.id);
  }
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('ISS-2094 the issues a run is named by', () => {
  it('serves each issue with its title and the parent its link, its drop or its comment names', async () => {
    // 2 is carried under 1 by a comment, 3 was dropped into 1, 4 is 1's child by its link
    await comment(2, 'Carried under ISS-1 (owner-approved plan); it stays open until it lands.');
    const dropped = await api(person, 'POST', `/api/issues/${id(3)}/transition`, {
      toStatus: 'dropped',
      reason: 'Triage DUPLICATE: ISS-1, which keeps the content',
    });
    expect(dropped.status, JSON.stringify(dropped.body)).toBe(200);
    await db.execute(sql`
      INSERT INTO issue_dependencies (project_id, from_issue_id, to_issue_id, kind)
      VALUES (${projectId}, ${id(1)}, ${id(4)}, 'decomposes')`);
    // none of these names a parent: a mention, another project's key, and itself
    await comment(5, 'This is not a duplicate of ISS-1; read ISS-1 beside it.');
    await comment(6, 'Folded into ZZ-1 on the other board.');
    await comment(7, 'Folded into ISS-7');

    const run = await runOver([2, 3, 4, 5, 6, 7]);
    const parent = { key: 'ISS-1', title: 'issue 1' };
    const work = [
      { key: 'ISS-2', title: 'issue 2', parent },
      { key: 'ISS-3', title: 'issue 3', parent },
      { key: 'ISS-4', title: 'issue 4', parent },
      { key: 'ISS-5', title: 'issue 5', parent: null },
      { key: 'ISS-6', title: 'issue 6', parent: null },
      { key: 'ISS-7', title: 'issue 7', parent: null },
    ];
    expect((await live()).get(run)?.work).toEqual(work);

    const res = await api(person, 'GET', `/api/agent-sessions?projectId=${projectId}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rows = (res.body.items ?? res.body) as Doc[];
    expect(rows.find((s) => s.pipelineRunId === run)?.work).toEqual(work);
  });

  it('follows the newest comment, and a retracted link is no parent', async () => {
    await comment(8, 'Folded into ISS-1.');
    await comment(8, 'Moved again.\n\nFolded into ISS-9: the plan changed.');
    await db.execute(sql`
      INSERT INTO issue_dependencies (project_id, from_issue_id, to_issue_id, kind, valid_until)
      VALUES (${projectId}, ${id(1)}, ${id(8)}, 'parent', now() - interval '1 hour')`);
    const run = await runOver([8]);
    expect((await live()).get(run)?.work).toEqual([
      { key: 'ISS-8', title: 'issue 8', parent: { key: 'ISS-9', title: 'issue 9' } },
    ]);
  });

  it('says what a run over no issue is', async () => {
    const judge = await runOver([], { role: 'qa', runRequirement: 'REQ-76' });
    const triage = await insertOneShotRun(db as never, {
      projectId,
      kind: 'system',
      metadata: { source: 'steward', acts: ['triage_draft'] },
    });
    const scheduled = await insertOneShotRun(db as never, {
      projectId,
      kind: 'system',
      metadata: { source: 'schedule.run' },
    });
    await db.execute(sql`
      INSERT INTO agent_sessions (id, project_id, user_id, pipeline_run_id, title, kind, status, metadata)
      VALUES (${randomUUID()}, ${projectId}, ${userId}, ${scheduled.id}, 'Weekly look', 'chat', 'running', '{}'::jsonb)`);
    const runs = await live();
    expect(runs.get(judge)?.title).toBe('Judge');
    expect(runs.get(judge)?.work).toEqual([]);
    expect(runs.get(triage.id)?.title).toBe('Triage');
    expect(runs.get(scheduled.id)?.title).toBe('Weekly look');
  });
});
