/**
 * ISS-2094 criterion 17 (owner, 2026-12-23): the master names each run it declares, in plain words. The
 * name is kept on the run, admitted or queued behind a refusal, and served first by the runs list and
 * the sessions index. An empty name, one past a row's line and a bare list of keys are refused by name
 * at the preflight and at the open, writing nothing; a run given no name reads by its issue's title.
 *
 * @direct-test-of packages/core/src/devices/run-name.ts
 * @direct-test-of packages/core/src/devices/run-session-queued.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestUser,
} from '../helpers/factories.js';
import { projectBuiltFrom } from '../helpers/pattern-world.js';

let projectId = '';
let box = '';
let person = '';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const { mintPat } = await import('../../src/credentials/pat.js');
  const admin = await createTestUser({ verified: true });
  projectId = await projectBuiltFrom(admin.id, null);
  await addProjectMember(projectId, admin.id, 'admin');
  person = await userToken(admin.id);
  const deviceId = await createTestDevice(admin.id);
  await bindTestRunner(projectId, deviceId);
  box = (
    await mintPat({
      permissions: ['*'],
      userId: admin.id,
      name: 'box-run-name',
      deviceId,
      projectIds: [projectId],
    })
  ).plaintext;
  const ids: string[] = [];
  for (const seq of [1, 2, 3, 4]) {
    const issue = await createTestIssue(projectId, admin.id, seq, {
      status: 'open',
      createdAt: new Date(),
    });
    ids.push(issue.id);
  }
  // 4 waits on 3, so a run over it is queued behind that edge
  await db.execute(sql`
    INSERT INTO issue_dependencies (project_id, from_issue_id, to_issue_id, kind)
    VALUES (${projectId}, ${ids[2]}, ${ids[3]}, 'blocks')`);
  const master = await api(box, 'POST', '/api/devices/me/master-session', {
    projectId,
    name: 'forge-master-names',
    maxJobPanes: 4,
  });
  expect(master.status, JSON.stringify(master.body)).toBe(200);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

/** A declaration as the box sends it: its own label is the keys, the master's words beside it. */
const declare = (issueKeys: string[], more: Record<string, unknown> = {}) =>
  api(box, 'POST', '/api/devices/me/run-sessions', {
    projectId,
    runId: randomUUID(),
    name: issueKeys.join('+'),
    issueKeys,
    ...more,
  });
const preflight = (runName: string) =>
  api(box, 'POST', '/api/devices/me/run-sessions/preflight', {
    projectId,
    issueKeys: ['ISS-1'],
    runName,
  });
const codes = (body: unknown): string[] =>
  (((body as Doc).error?.refusals ?? []) as Doc[]).map((r) => String(r.code));

/** The project's runs by the first issue each carries, as the runs list and the sessions index serve them. */
async function served() {
  const runs = await api(person, 'GET', `/api/projects/${projectId}/runs/standing?scope=live`);
  expect(runs.status, JSON.stringify(runs.body)).toBe(200);
  const sessions = await api(person, 'GET', `/api/agent-sessions?projectId=${projectId}`);
  expect(sessions.status, JSON.stringify(sessions.body)).toBe(200);
  const rows = (sessions.body.items ?? sessions.body) as Doc[];
  return (key: string) => {
    const run = (runs.body.items as Doc[]).find((r) => r.issues[0] === key);
    return {
      name: run?.name,
      title: run?.title,
      keys: run?.issues,
      session: rows.find((s) => s.pipelineRunId === run?.id)?.runName,
    };
  };
}

describe('ISS-2094 the name a master declares its run with', () => {
  it.each([
    ['', 'RUN_NAME_EMPTY'],
    ['  \t', 'RUN_NAME_EMPTY'],
    ['a'.repeat(81), 'RUN_NAME_TOO_LONG'],
    ['ISS-1+ISS-2', 'RUN_NAME_ONLY_KEYS'],
  ])('refuses %j as %s at the preflight and at the open, writing nothing', async (name, code) => {
    const asked = await preflight(name);
    expect([asked.status, codes(asked.body)]).toEqual([400, [code]]);
    const opened = await declare(['ISS-1'], { runName: name });
    expect([opened.status, codes(opened.body)]).toEqual([400, [code]]);
    const [written] = (await db.execute(sql`
      SELECT count(*)::int AS n FROM agent_sessions
       WHERE project_id = ${projectId} AND kind = 'run_session'`)) as unknown as Array<{
      n: number;
    }>;
    expect(written?.n).toBe(0);
  });

  it('keeps the name on the run and serves it first, its keys beside it', async () => {
    const runName = 'Phòng chat đi qua receiver';
    expect((await preflight(runName)).status).toBe(200);
    const opened = await declare(['ISS-1', 'ISS-2'], { runName: `  ${runName} ` });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect((await served())('ISS-1')).toEqual({
      name: runName,
      title: runName,
      keys: ['ISS-1', 'ISS-2'],
      session: runName,
    });
  });

  it('keeps the name of a run queued behind a refusal', async () => {
    const queued = await declare(['ISS-4'], { runName: 'Merge eight branches into dev' });
    expect(codes(queued.body)).toEqual(['ISSUE_BLOCKED']);
    expect((await served())('ISS-4')).toMatchObject({
      name: 'Merge eight branches into dev',
      session: 'Merge eight branches into dev',
    });
  });

  // a box from before the flag sends its label alone, a bare key list on every run
  it('opens a run declared with no name, which reads by its issue', async () => {
    const opened = await declare(['ISS-3']);
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect((await served())('ISS-3')).toMatchObject({
      name: null,
      title: 'issue 3',
      session: null,
    });
  });
});
