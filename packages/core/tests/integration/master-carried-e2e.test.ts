/**
 * ISS-1777: a fresh master session's brief opens on what the session before it was carrying: the
 * project's urgent work already under way and the messages the old pane never applied. ISS-2343: an
 * urgent issue its own decision holds on a condition Forge reads that has not happened is counted, not named.
 *
 * @direct-test-of packages/core/src/masters/carried.ts
 * @direct-test-of packages/core/src/masters/owed.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { carriedLine, readCarried } from '../../src/masters/carried.js';
import { readMasterWork } from '../../src/masters/owed-compose.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';
import { pairTestBox } from '../helpers/paired-box.js';

let projectId = '';
let deviceId = '';
let hotfix = { id: '', key: '' };
let held = { id: '', key: '' };
let oldSession = '';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const owner = await createTestUser({ verified: true });
  projectId = (await createTestProject(owner.id)).id;
  deviceId = (await pairTestBox(projectId, { pairedBy: owner.id, actsAs: null })).deviceId;
  const at = new Date(Date.now() - 3_600_000);
  hotfix = await createTestIssue(projectId, owner.id, 295, {
    status: 'in_progress',
    priority: 'critical',
    createdAt: at,
  });
  await createTestIssue(projectId, owner.id, 296, {
    status: 'in_progress',
    priority: 'low',
    createdAt: at,
  });
  await createTestIssue(projectId, owner.id, 297, {
    status: 'open',
    priority: 'medium',
    createdAt: at,
  });
  held = await createTestIssue(projectId, owner.id, 298, {
    status: 'awaiting_release',
    priority: 'high',
    createdAt: at,
  });
  const decided = await api(await userToken(owner.id), 'POST', `/api/issues/${held.id}/events`, {
    kind: 'decision',
    contract: 1,
    fields: [
      { key: 'decision', value: 'Keep the release held' },
      { key: 'why', value: 'the app refuses to start without its SSO client' },
      { key: 'until', value: 'question 583e9932 answered or variable SID_SSO_CLIENT_ID set' },
    ],
  });
  expect(decided.status, JSON.stringify(decided.body)).toBeLessThan(300);
  const run = randomUUID();
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, created_at, metadata)
    VALUES (${run}, ${projectId}, 'system', 'completed', now(), '{}'::jsonb)`);
  oldSession = randomUUID();
  await db.execute(sql`
    INSERT INTO agent_sessions (id, project_id, device_id, pipeline_run_id, kind, status, started_at, created_at, updated_at)
    VALUES (${oldSession}, ${projectId}, ${deviceId}, ${run}, 'master', 'completed', now() - interval '2 hours', now() - interval '2 hours', now() - interval '10 minutes')`);
  await db.execute(sql`
    INSERT INTO session_inbox (agent_session_id, seq, kind, intent_id, body)
    VALUES (${oldSession}, 1, 'inject', 'say-1', 'Decision recorded on ISS-295: ship the hotfix to production now.'),
           (${oldSession}, 2, 'inject', 'say-2', 'already read by the old pane')`);
  await db.execute(
    sql`UPDATE session_inbox SET applied_at = now(), applied_turn = 3 WHERE intent_id = 'say-2'`,
  );
}, 120_000);

afterAll(closeWorld);

describe('what the master before this one was carrying', () => {
  it('reads the urgent work under way and the message it never applied, nothing else', async () => {
    const c = await readCarried(projectId);
    expect(c.urgent.map((u) => u.issueId)).toEqual([hotfix.id]);
    expect(c.messages.map((m) => m.body)).toEqual([
      'Decision recorded on ISS-295: ship the hotfix to production now.',
    ]);
  });

  it('heads the first brief and the whole nudge before the order of the pass', async () => {
    const { work } = await readMasterWork(deviceId, projectId);
    expect(work.admissible).toBe(1);
    expect(work.owedLine.startsWith(' FIRST') || work.owedLine.startsWith('FIRST')).toBe(true);
    expect(work.owedLine).toContain(hotfix.id);
    expect(work.owedLine).toContain('ship the hotfix to production now');
    expect(work.nudge.startsWith('Pass. FIRST')).toBe(true);
    expect(work.nudge.indexOf('FIRST')).toBeLessThan(work.nudge.indexOf('admissible issue'));
  });

  it('counts the urgent issue held on a condition Forge reads, names it once the condition happens', async () => {
    const c = await readCarried(projectId);
    expect(c.urgent.map((u) => u.issueId)).toEqual([hotfix.id]);
    expect(c.held).toBe(1);
    const line = carriedLine(c);
    expect(line).toContain(hotfix.id);
    expect(line).not.toContain(held.id);
    expect(line).toContain('1 more urgent issue is under way but held, not listed');
    await db.execute(sql`
      INSERT INTO project_secrets (project_id, scope, name, value_enc)
      VALUES (${projectId}, 'var', 'sid-sso-client-id', ${Buffer.from('x')})`);
    await db.execute(sql`
      INSERT INTO project_variables (project_id, key, type, protected, secret_name, fingerprint)
      VALUES (${projectId}, 'SID_SSO_CLIENT_ID', 'secret', true, 'sid-sso-client-id', 'f')`);
    const lapsed = await readCarried(projectId);
    expect(lapsed.urgent.map((u) => u.issueId)).toEqual([hotfix.id, held.id]);
    expect(lapsed.held).toBe(0);
    await db.execute(sql`UPDATE issues SET priority = 'low' WHERE id = ${held.id}`);
  });

  it('adds nothing where a live master session is the only one', async () => {
    await db.execute(sql`UPDATE issues SET priority = 'low' WHERE id = ${hotfix.id}`);
    await db.execute(sql`DELETE FROM session_inbox WHERE agent_session_id = ${oldSession}`);
    const { work } = await readMasterWork(deviceId, projectId);
    expect(work.nudge).not.toContain('FIRST');
    expect(work.owedLine).not.toContain('FIRST');
  });
});
