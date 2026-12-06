/**
 * ISS-1650: a pool prepare answers within its bound, under the box's 15 s wait.
 *
 * - A project whose agents' chat sessions made many calls, beside many sessions, prepares in time:
 *   the door map's call tally looked each turn token's session up as text, one scan of every
 *   session per call, and forge's prepare passed the box's wait on it.
 * - A prepare whose step cannot finish in the bound is refused POOL_PREPARE_OVER_BOUND, naming the
 *   step still running and each step's time, and the job it held is given back unbriefed once that
 *   step ends.
 *
 * @direct-test-of packages/core/src/devices/prepare-bound.ts
 * @direct-test-of packages/core/src/devices/claim.ts
 * @direct-test-of packages/core/src/lib/step-clock.ts
 * @direct-test-of packages/core/src/metrics/door-use.ts
 * @direct-test-of packages/core/src/prompt/door-map.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.POOL_PREPARE_BOUND_MS = '4000';
});

import { db } from '../../src/db/client.js';
import { api } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';

/** Forge's live shape on 2026-12-06: about 2,000 turn-token calls in 30 days beside many sessions. */
const SESSIONS = 20_000;
const TURN_TOKENS = 100;
const TURN_CALLS = 1_500;

let projectId = '';
let ownerId = '';
let runId = '';
let boxPat = '';
let sessionId = '';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const { mintPat } = await import('../../src/credentials/pat.js');
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  const box = await createTestDevice(ownerId);
  await bindTestRunner(projectId, box);
  boxPat = (
    await mintPat({
      permissions: ['*'],
      userId: ownerId,
      name: 'box-prepare-bound',
      deviceId: box,
      projectIds: [projectId],
    })
  ).plaintext;
  const master = await api(boxPat, 'POST', '/api/devices/me/master-session', {
    projectId,
    name: 'prepare-bound-master',
    maxJobPanes: 1,
  });
  expect(master.status, JSON.stringify(master.body)).toBeLessThan(300);
  sessionId = (master.body as Doc).sessionId as string;
  runId = randomUUID();
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status)
    VALUES (${runId}, ${projectId}, 'interactive', 'running')`);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

async function queueJob(): Promise<string> {
  const jobId = randomUUID();
  await db.execute(sql`
    INSERT INTO jobs (id, project_id, pipeline_run_id, created_by, type, status, payload)
    VALUES (${jobId}, ${projectId}, ${runId}, ${ownerId}, 'custom', 'queued',
            ${JSON.stringify({ promptString: 'look at the project' })}::jsonb)`);
  return jobId;
}

const prepare = async (jobId: string) => {
  const res = await api(boxPat, 'POST', '/api/devices/me/pool/prepare', { jobId, sessionId });
  return { status: res.status, body: res.body as Doc };
};

/** Chat sessions' turn tokens, each a session's own, and their calls over the last days. */
async function plantChatCalls(): Promise<void> {
  const { mintPat } = await import('../../src/credentials/pat.js');
  await db.execute(sql`
    INSERT INTO agent_sessions (project_id, pipeline_run_id, kind)
    SELECT ${projectId}::uuid, ${runId}::uuid, 'chat' FROM generate_series(1, ${SESSIONS})`);
  const sessions = await rows<{ id: string }>(
    sql`SELECT id FROM agent_sessions WHERE project_id = ${projectId} AND kind = 'chat' LIMIT ${TURN_TOKENS}`,
  );
  const tokens: string[] = [];
  for (const s of sessions) {
    const minted = await mintPat({
      permissions: ['*'],
      userId: ownerId,
      name: `turn:${s.id}`,
      projectIds: [projectId],
    });
    tokens.push(minted.row.id);
  }
  await db.execute(sql`
    INSERT INTO mcp_audit_log (user_id, token_id, tool, action, result_code, created_at)
    SELECT ${ownerId}::uuid, (${`{${tokens.join(',')}}`}::uuid[])[1 + g % ${tokens.length}], 'forge_support', 'member', 'ok',
      now() - (g % 20) * interval '1 day'
    FROM generate_series(1, ${TURN_CALLS}) g`);
  await db.execute(sql`ANALYZE agent_sessions`);
  await db.execute(sql`ANALYZE mcp_audit_log`);
}

describe('a pool prepare answers within its bound (ISS-1650)', () => {
  it('prepares a project whose chat sessions made many calls beside many sessions', async () => {
    await plantChatCalls();
    const jobId = await queueJob();
    const started = performance.now();
    const res = await prepare(jobId);
    const took = performance.now() - started;
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body.prepared as Doc).systemPrompt).toContain('## Your map');
    expect(took).toBeLessThan(4_000);
  }, 120_000);

  it('refuses a prepare whose step cannot finish by name, and gives its hold back', async () => {
    const jobId = await queueJob();
    let unlock: () => void = () => {};
    const locked = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    let lockTaken: () => void = () => {};
    const taken = new Promise<void>((resolve) => {
      lockTaken = resolve;
    });
    // another writer holds the job's row, so the hold waits past the bound
    const holder = db
      .transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM jobs WHERE id = ${jobId} FOR UPDATE`);
        lockTaken();
        await locked;
        tx.rollback();
      })
      .catch(() => {});
    await taken;

    const started = performance.now();
    const res = await prepare(jobId);
    const took = performance.now() - started;
    expect([res.status, res.body.code], JSON.stringify(res.body)).toEqual([
      409,
      'POOL_PREPARE_OVER_BOUND',
    ]);
    expect(took).toBeGreaterThanOrEqual(3_900);
    expect(took).toBeLessThan(8_000);
    const detail = String(res.body.detail);
    expect(detail).toContain(`job ${jobId} was not prepared within its 4000 ms bound`);
    expect(detail).toMatch(/Slowest steps: hold \d+ ms, \d+ statements?, still running; /);
    expect(detail).toMatch(/; admission \d+ ms, \d+ statements?/);

    unlock();
    await holder;
    // the late hold lands once the row is free, and its next step gives it back unbriefed
    await new Promise((r) => setTimeout(r, 1_500));
    const [job] = await rows<{ held_by: string | null; status: string; model_used: string | null }>(
      sql`SELECT held_by, status, model_used FROM jobs WHERE id = ${jobId}`,
    );
    expect(job).toEqual({ held_by: null, status: 'queued', model_used: null });

    // with nothing in its way, the same job prepares at once
    const again = await prepare(jobId);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
  }, 60_000);
});
