// @direct-test-of packages/core/src/devices/run-slots-work.ts
// @direct-test-of packages/core/src/devices/run-slots-read.ts
// @direct-test-of packages/core/src/devices/box-slots.ts
// @direct-test-of packages/core/src/devices/runs-in-use.ts
// @direct-test-of packages/core/src/db/schema-box-slots.ts
// @direct-test-of packages/core/src/devices/run-session-routes.ts
// @direct-test-of packages/core/src/masters/admissible-line.ts

import { type SQL, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import type { RequestIdVars } from '../../src/middleware/request-id.js';
import { userToken } from '../helpers/api.js';
import { boxesSettled, workOut } from '../helpers/box-slots.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

let app: Hono<{ Variables: RequestIdVars }>;
let ownerId = '';
let person = '';
const token: Record<string, string> = {};

const readyIssue = (projectId: string, seq: number) =>
  db.execute(sql`
    INSERT INTO issues (project_id, iss_seq, title, status, priority, created_by_id)
    VALUES (${projectId}, ${seq}, ${`issue ${seq}`}, 'open', 'medium', ${ownerId})`);

/** A status a test plants by hand, past the guard that only the kernel writes one. */
const kernelWrite = (write: SQL) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('forge.kernel_txn', txid_current()::text, true)`);
    await tx.execute(write);
  });

async function projectWithWork(boxId: string, issues: number): Promise<string> {
  const id = (await createTestProject(ownerId)).id;
  await bindTestRunner(id, boxId);
  for (let seq = 1; seq <= issues; seq += 1) await readyIssue(id, seq);
  return id;
}

async function call(bearer: string, method: string, path: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const sent = /db;dur=[0-9.]+;desc="(\d+) quer/.exec(res.headers.get('server-timing') ?? '')?.[1];
  if (sent === undefined) throw new Error('the response names no query count');
  return { status: res.status, json: (await res.json()) as Doc, queries: Number(sent) };
}

const preflight = (box: string, projectId: string, key: string) =>
  call(token[box] as string, 'POST', '/api/devices/me/run-sessions/preflight', {
    projectId,
    issueKeys: [key],
  });
const open = (box: string, projectId: string, key: string) =>
  call(token[box] as string, 'POST', '/api/devices/me/run-sessions', {
    projectId,
    runId: crypto.randomUUID(),
    issueKeys: [key],
    name: key,
  });

async function boxFor(name: string, projects: string[], maxSubagents: number, boxId: string) {
  const { mintPat } = await import('../../src/credentials/pat.js');
  await db.execute(sql`UPDATE devices SET max_subagents = ${maxSubagents} WHERE id = ${boxId}`);
  token[name] = (
    await mintPat({
      permissions: ['*'],
      userId: ownerId,
      name,
      deviceId: boxId,
      projectIds: projects,
    })
  ).plaintext;
}

beforeAll(async () => {
  testEnv();
  app = (await import('../../src/index.js')).app;
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  person = await userToken(ownerId);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

async function costOnABoxWith(others: number) {
  const name = `box-${others}`;
  const boxId = await createTestDevice(ownerId);
  const mine = await projectWithWork(boxId, 4);
  const rest: string[] = [];
  for (let n = 0; n < others; n += 1) rest.push(await projectWithWork(boxId, 2));
  await boxFor(name, [mine, ...rest], 12, boxId);
  const master = await call(token[name] as string, 'POST', '/api/devices/me/master-session', {
    projectId: mine,
    name: 'm',
    maxJobPanes: 2,
    maxSubagents: 12,
  });
  expect(master.status, JSON.stringify(master.json)).toBe(200);
  await workOut(boxId);
  const first = await open(name, mine, 'ISS-1');
  expect(first.status, JSON.stringify(first.json)).toBe(200);
  await boxesSettled();
  const asked = await preflight(name, mine, 'ISS-2');
  expect(asked.status, JSON.stringify(asked.json)).toBe(200);
  const opened = await open(name, mine, 'ISS-2');
  expect(opened.status, JSON.stringify(opened.json)).toBe(200);
  await boxesSettled();
  const standing = await call(person, 'GET', `/api/projects/${mine}/masters/standing`);
  expect((standing.json as Doc).slots.subagents).toMatchObject({ inUse: 2, capacity: 12 });
  return { preflight: asked.queries, open: opened.queries, standing: standing.queries };
}

describe('a run declaration and what a box gives', () => {
  it('sends as many statements on a box of nine projects as on a box of one', async () => {
    const alone = await costOnABoxWith(0);
    const crowded = await costOnABoxWith(8);
    console.info('statements per ask', { alone, crowded });
    expect(crowded).toEqual(alone);
  }, 120_000);

  it('is answered from the kept row, and a run opened or closed has it worked out again behind it', async () => {
    const boxId = await createTestDevice(ownerId);
    const mine = await projectWithWork(boxId, 4);
    await boxFor('kept', [mine], 1, boxId);
    await workOut(boxId);
    expect((await open('kept', mine, 'ISS-1')).status).toBe(200);
    await boxesSettled();
    // the box grew, and nothing has worked it out since: the answer is still the kept one
    await db.execute(sql`UPDATE devices SET max_subagents = 3 WHERE id = ${boxId}`);
    const kept = await preflight('kept', mine, 'ISS-2');
    expect(JSON.stringify(kept.json)).toContain('may run 1 subagent(s) on this box');
    await boxesSettled();
    expect((await preflight('kept', mine, 'ISS-2')).status).toBe(200);
  }, 60_000);

  it('is refused by name where the box was never worked out or not lately, and never waits for it', async () => {
    const boxId = await createTestDevice(ownerId);
    const mine = await projectWithWork(boxId, 4);
    await boxFor('unknown', [mine], 4, boxId);
    expect((await open('unknown', mine, 'ISS-1')).status).toBe(200);
    await boxesSettled();
    const refusedWith = async (words: string) => {
      const r = await preflight('unknown', mine, 'ISS-2');
      expect(r.status).toBe(422);
      expect((r.json as Doc).error.refusals[0].code).toBe('RUN_SLOT_UNAVAILABLE');
      expect(JSON.stringify(r.json)).toContain(words);
    };
    await db.execute(sql`DELETE FROM box_slots WHERE device_id = ${boxId}`);
    await refusedWith("the box's slots were never worked out");
    await boxesSettled();
    expect((await preflight('unknown', mine, 'ISS-2')).status).toBe(200);
    await db.execute(sql`
      UPDATE box_slots SET worked_out_at = now() - interval '3 minutes' WHERE device_id = ${boxId}`);
    await refusedWith("the box's slots were last worked out at");
    await boxesSettled();
    expect((await preflight('unknown', mine, 'ISS-2')).status).toBe(200);
  }, 60_000);

  it('tells a master the slots in use as they are now, naming what holds each one no run stands for', async () => {
    const boxId = await createTestDevice(ownerId);
    const mine = await projectWithWork(boxId, 4);
    await boxFor('held', [mine], 2, boxId);
    await workOut(boxId);
    expect((await open('held', mine, 'ISS-1')).status).toBe(200);
    await boxesSettled();
    expect((await open('held', mine, 'ISS-2')).status).toBe(200);
    await boxesSettled();
    const { admissibleLine, runSlotsOf } = await import('../../src/masters/admissible-line.js');
    const next = { issueId: 'i', issueKey: 'ISS-3', priority: 'medium' };
    const line = async () => admissibleLine([next], await runSlotsOf(boxId, mine));
    // every holder a standing run: the count is the runs standing, with nothing more to say
    expect(await line()).toContain("all 2 of the project's in use: ISS-3");

    // one run is over and its session never ended: standing lists one run, the slots still hold two
    await kernelWrite(sql`
      UPDATE pipeline_runs SET status = 'completed', finished_at = now()
       WHERE id = (SELECT s.pipeline_run_id FROM agent_sessions s
                    WHERE s.device_id = ${boxId} AND s.kind = 'run_session'
                    ORDER BY s.created_at LIMIT 1)`);
    const standing = await call(person, 'GET', `/api/projects/${mine}/runs/standing?scope=live`);
    expect((standing.json as Doc).items).toHaveLength(1);
    expect(await line()).toMatch(
      /all 2 of the project's in use \(1 run\(s\) standing; 1 run session\(s\) still running on this box that runs\/standing does not list: "run: ISS-1" \(box run [0-9a-f-]{36}, run completed\)\)/,
    );

    // a session ended since the box was worked out holds nothing, whatever the kept row says
    await kernelWrite(sql`
      UPDATE agent_sessions SET status = 'completed' WHERE device_id = ${boxId} AND kind = 'run_session'`);
    expect(await line()).toContain('open for you to build');
  }, 60_000);

  it('never opens past the box on a lent slot another project took since', async () => {
    const boxId = await createTestDevice(ownerId);
    const [a, b] = [await projectWithWork(boxId, 4), await projectWithWork(boxId, 0)];
    await boxFor('pair', [a, b], 2, boxId);
    await workOut(boxId);
    expect((await open('pair', a, 'ISS-1')).status).toBe(200);
    await boxesSettled();
    const [row] = (await db.execute(sql`
      SELECT answer FROM box_slots WHERE device_id = ${boxId}`)) as unknown as Array<{
      answer: Doc;
    }>;
    // the kept row as it stands where a's second slot is a lent one, and b's floor opens after it
    const answer = row?.answer as Doc;
    answer.projects.find((p: Doc) => p.projectId === a).ceiling = { share: 1, lent: 1 };
    await readyIssue(b, 1);
    expect((await open('pair', b, 'ISS-1')).status).toBe(200);
    await boxesSettled();
    await db.execute(sql`
      UPDATE box_slots SET answer = ${JSON.stringify(answer)}::jsonb, worked_out_at = now()
       WHERE device_id = ${boxId}`);
    const past = await preflight('pair', a, 'ISS-2');
    expect(past.status, JSON.stringify(past.json)).toBe(422);
  }, 60_000);
});
