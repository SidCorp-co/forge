import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  closeWorld,
  type Doc,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
  seedIssueStatus,
} from '../helpers/factories.js';

// A master's `run declare` writes the box's row without core, so a dispatch on an unstarted issue a
// live blocks edge holds was accepted and then refused at every sweep. The preflight asks core the
// open's own question at declare time, writing nothing.

let say: (method: string, path: string, body?: unknown) => Promise<Reply>;
let projectId = '';
let deviceId = '';
let ownerUserId = '';
const ids: Record<number, string> = {};

async function issue(seq: number, status: string, ownerId: string): Promise<void> {
  const [row] = (await db.execute(sql`
    INSERT INTO issues (project_id, iss_seq, title, status, created_by_id)
    VALUES (${projectId}, ${seq}, ${`issue ${seq}`}, 'open', ${ownerId})
    RETURNING id
  `)) as unknown as Array<{ id: string }>;
  ids[seq] = String(row?.id);
  if (status === 'closed')
    await db.execute(sql`UPDATE issues SET merged_at = now() WHERE id = ${ids[seq]}`);
  if (status !== 'open') await seedIssueStatus(ids[seq] as string, status);
}

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { mintPat } = await import('../../src/credentials/pat.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  ownerUserId = ownerId;
  projectId = (await createTestProject(ownerId)).id;
  deviceId = await createTestDevice(ownerId);
  await bindTestRunner(projectId, deviceId);
  await issue(1, 'in_progress', ownerId);
  await issue(2, 'open', ownerId);
  await issue(3, 'open', ownerId);
  await issue(4, 'closed', ownerId);
  await issue(5, 'open', ownerId);
  await issue(6, 'open', ownerId);
  await db.execute(sql`
    INSERT INTO issue_dependencies (project_id, from_issue_id, to_issue_id, kind)
    VALUES (${projectId}, ${ids[1]}, ${ids[2]}, 'blocks')
  `);
  const box = (
    await mintPat({
      permissions: ['*'],
      userId: ownerId,
      name: 'box',
      deviceId,
      projectIds: [projectId],
    })
  ).plaintext;
  const as = requester(app, { box }) as (
    who: 'box',
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<Reply>;
  say = (method, path, body) => as('box', method, path, body);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const preflight = (keys: string[]) =>
  say('POST', '/api/devices/me/run-sessions/preflight', { projectId, issueKeys: keys });
const codes = (r: Reply): string[] =>
  ((r.json as Doc).error?.refusals ?? []).map((x: Doc) => x.code);

describe('run-session preflight', () => {
  it('refuses a blocked issue by name, naming the edge and what it waits on', async () => {
    const r = await preflight(['ISS-2']);
    expect(r.status).toBe(422);
    expect(codes(r)).toContain('ISSUE_BLOCKED');
    const detail = JSON.stringify(r.json);
    expect(detail).toContain('ISS-1');
    expect(detail).toContain('in_progress');
  });

  it('answers an unblocked issue and writes no run or session', async () => {
    const before = (await db.execute(
      sql`SELECT count(*)::int AS n FROM agent_sessions WHERE project_id = ${projectId}`,
    )) as unknown as Array<{ n: number }>;
    const r = await preflight(['ISS-3']);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true });
    const after = (await db.execute(
      sql`SELECT count(*)::int AS n FROM agent_sessions WHERE project_id = ${projectId}`,
    )) as unknown as Array<{ n: number }>;
    expect(after[0]?.n).toBe(before[0]?.n);
  });

  it('refuses one blocked member of a group by name', async () => {
    const r = await preflight(['ISS-3', 'ISS-2']);
    expect(codes(r)).toContain('ISSUE_BLOCKED');
  });

  // FB-273: a closed issue declared beside one in work is a take on it, refused by name. A run over
  // closed issues alone is a judge and opens taking nothing (ISS-576, run-declared-over-closed-e2e).
  it('refuses a closed issue in a group with one in work, at the preflight and at the open', async () => {
    const r = await preflight(['ISS-3', 'ISS-4']);
    expect(r.status).toBe(422);
    expect(codes(r)).toEqual(['ISSUE_AT_REST']);
    expect(JSON.stringify(r.json)).toContain('`closed`');
    const open = await say('POST', '/api/devices/me/run-sessions', {
      projectId,
      runId: crypto.randomUUID(),
      issueKeys: ['ISS-3', 'ISS-4'],
      name: 'ISS-3',
    });
    expect(codes(open)).toEqual(['ISSUE_AT_REST']);
  });

  it('answers a closed issue alone, a judge taking nothing', async () => {
    const r = await preflight(['ISS-4']);
    expect([r.status, r.json]).toEqual([200, { ok: true }]);
  });

  it('refuses the same issue at the open, so the preflight and the open say one thing', async () => {
    const r = await say('POST', '/api/devices/me/run-sessions', {
      projectId,
      runId: crypto.randomUUID(),
      issueKeys: ['ISS-2'],
      name: 'ISS-2',
    });
    expect(codes(r)).toContain('ISSUE_BLOCKED');
  });

  it('refuses an issue a live run holds before anything is made, as the open refuses it (ISS-2284 c89)', async () => {
    const open = (key: string) =>
      say('POST', '/api/devices/me/run-sessions', {
        projectId,
        runId: crypto.randomUUID(),
        issueKeys: [key],
        name: key,
      });
    const holder = await open('ISS-5');
    expect(holder.status, JSON.stringify(holder.json)).toBe(200);
    const before = await db.execute(sql`SELECT count(*)::int AS n FROM agent_sessions`);
    const asked = await preflight(['ISS-5']);
    expect(codes(asked)).toEqual(['ISSUE_LEASE_HELD']);
    expect(JSON.stringify(asked.json)).toContain('forge-runner run close');
    expect(await db.execute(sql`SELECT count(*)::int AS n FROM agent_sessions`)).toEqual(before);
    expect(codes(await open('ISS-5'))).toContain('ISSUE_LEASE_HELD');
  });

  it('lets a second builder of the same master share an issue at the preflight, as at the open', async () => {
    await db.execute(sql`
      INSERT INTO agent_sessions (project_id, user_id, device_id, pipeline_run_id, kind, status)
      SELECT ${projectId}, ${ownerUserId}, ${deviceId}, pipeline_run_id, 'master', 'running'
        FROM agent_sessions WHERE project_id = ${projectId} LIMIT 1
    `);
    const first = await say('POST', '/api/devices/me/run-sessions', {
      projectId,
      runId: crypto.randomUUID(),
      issueKeys: ['ISS-6'],
      name: 'ISS-6',
    });
    expect(first.status, JSON.stringify(first.json)).toBe(200);
    const asked = await preflight(['ISS-6']);
    expect([asked.status, asked.json]).toEqual([200, { ok: true }]);
  });
});
