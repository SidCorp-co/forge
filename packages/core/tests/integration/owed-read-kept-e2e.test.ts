// The owed read answers from the verdict's keep, composing again only after an owed-changing write (ISS-2304 r13), which starts that composing itself (r14); the reader takes the previous keep while it runs (r19), after a room write with its room parts read again (r21).
// @direct-test-of packages/core/src/masters/owed-cache.ts
// @direct-test-of packages/core/src/masters/owed-read.ts
// @direct-test-of packages/core/src/masters/owed-written.ts
// @direct-test-of packages/core/src/db/table-writes.ts
// @direct-test-of packages/core/src/masters/device-routes.ts
// @direct-test-of packages/core/src/masters/service.ts

import { appendFileSync } from 'node:fs';
import { recordAction } from '@forge/contracts/record-events';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { readMasterWorkForVerdict, resetOwedCache } from '../../src/masters/owed-cache.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { bindTestRunner, createTestDevice, createTestUser } from '../helpers/factories.js';
import { seedAtScale } from '../helpers/scale-world.js';
import { statementDepths } from '../helpers/statement-depth.js';

vi.unmock('../../src/masters/owed-cache.js');

let token: string;
let ownerId: string;
let projectId: string;
let app: Awaited<typeof import('../../src/index.js')>['app'];

const KEPT_STATEMENTS = 20;
// the boxes other masters read this project from, each kept and composed again behind a write
const OTHER_BOXES = 10;
const boxes: string[] = [];
let box: { token: string; runnerId: string };

// register sends 6 statements and a kept verdict 16 in 15 steps on this seed
const REGISTER_STATEMENTS = 8;
const VERDICT_STATEMENTS = 20;
const VERDICT_STEPS = 18;
const VERDICT_ROWS = 100;

const paneFacts = {
  restarting: null,
  terminal: true,
  standing: 'proceed',
  pane: 'alive',
  capability: null,
  serversReadable: true,
  work: { poolWaits: false, jobPanes: 0 },
  conversation: { id: 'conv-1', transcript: 'present', elsewhere: 'none' },
  placement: null,
  holding: { kind: 'nothing' },
  turn: { kind: 'ended' },
  idle: {
    noWorkForSeconds: 0,
    pane: null,
    children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
  },
  limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
  nudge: { last: null, since: 'unreported' },
};

async function fromBox(route: '' | '/verdict', body: unknown) {
  const started = performance.now();
  const res = await app.request(`/api/devices/me/master-session${route}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${box.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const answer = (await res.json()) as { work?: { digest: string } };
  const timing = res.headers.get('Server-Timing') ?? '';
  const read = /desc="(\d+) quer\w+(?:, (\d+) rows?)?/.exec(timing);
  const statements = Number(read?.[1] ?? Number.NaN);
  const rows = Number(read?.[2] ?? 0);
  const ms = Math.round(performance.now() - started);
  if (process.env.OWED_SCALE_OUT)
    appendFileSync(
      process.env.OWED_SCALE_OUT,
      `master-session${route}: ${statements} statements, ${rows} rows, ${ms} ms\n`,
    );
  expect(res.status, JSON.stringify(answer).slice(0, 400)).toBe(200);
  return { answer, statements, rows, ms, timing };
}

async function owed() {
  const started = performance.now();
  const res = await app.request(`/api/projects/${projectId}/masters/owed`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = (await res.json()) as { composedAt: string; generatedAt: string };
  const timing = res.headers.get('Server-Timing') ?? '';
  const statements = Number(/desc="(\d+) quer/.exec(timing)?.[1] ?? Number.NaN);
  const ms = Math.round(performance.now() - started);
  if (process.env.OWED_SCALE_OUT)
    appendFileSync(process.env.OWED_SCALE_OUT, `owed: ${statements} statements, ${ms} ms\n`);
  expect(res.status, JSON.stringify(body).slice(0, 400)).toBe(200);
  return { statements, ms, body, timing };
}

async function decide(): Promise<number> {
  const [row] = (await db.execute(sql`
    INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload)
    SELECT i.id, 'user', ${ownerId}::uuid, 'agent', ${recordAction('decision')}, '{}'::jsonb
      FROM issues i WHERE i.project_id = ${projectId}::uuid LIMIT 1
    RETURNING created_at`)) as unknown as Array<{ created_at: string }>;
  return Date.parse(String(row?.created_at));
}

// a read seconds after a write may answer the previous keep: the one composition it started lands after it
async function composedAfter(at: number) {
  for (let tries = 0; ; tries++) {
    const read = await owed();
    if (Date.parse(read.body.composedAt) > at || tries >= 120) return read;
    await new Promise((r) => setTimeout(r, 250));
  }
}

beforeAll(async () => {
  testEnv();
  ({ app } = await import('../../src/index.js'));
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  ownerId = (await createTestUser({ verified: true })).id;
  token = await signUserToken(ownerId);
  projectId = await seedAtScale(ownerId, {
    requirements: 88,
    criteriaPerRequirement: 3,
    issues: 1100,
    criteriaPerIssue: 2,
    verdictsPerCriterion: 1,
    releases: 20,
    feedback: 30,
    activityPerIssue: 2,
    open: 400,
    live: true,
    states: true,
  });
  const deviceId = await createTestDevice(ownerId);
  const runnerId = await bindTestRunner(projectId, deviceId);
  const { mintPat } = await import('../../src/credentials/pat.js');
  const pat = await mintPat({
    permissions: ['*'],
    userId: ownerId,
    name: 'box',
    deviceId,
    projectIds: [projectId],
  });
  box = { token: pat.plaintext, runnerId };
  for (let i = 0; i < OTHER_BOXES; i++) boxes.push(await createTestDevice(ownerId));
}, 600_000);

afterAll(closeWorld);

describe('the owed read from the kept composition', () => {
  it('composes on the first read, answers the second from the keep, and after a decision the previous keep at once, then the fresh one (r19)', async () => {
    const first = await owed();
    expect(first.statements).toBeGreaterThan(KEPT_STATEMENTS * 3);
    const second = await owed();
    expect(second.statements).toBeLessThanOrEqual(KEPT_STATEMENTS);
    expect(second.body.composedAt).toBe(first.body.composedAt);
    expect(Date.parse(second.body.generatedAt)).toBeGreaterThan(Date.parse(second.body.composedAt));

    const decidedAt = await decide();
    const after = await owed();
    expect(after.statements, 'the read after a write waits on no composition').toBeLessThanOrEqual(
      KEPT_STATEMENTS,
    );
    expect(after.body.composedAt).toBe(first.body.composedAt);
    const fresh = await composedAfter(decidedAt);
    expect(fresh.statements).toBeLessThanOrEqual(KEPT_STATEMENTS);
  }, 300_000);

  it('a room line written since the keep is never answered from it as kept: the read reads the room parts again, and only them (r19, r21)', async () => {
    const kept = await owed();
    const [row] = (await db.execute(sql`
      WITH c AS (
        INSERT INTO integration_connections (owner_type, owner_id, provider, active)
        VALUES ('user', ${ownerId}, 'rocketchat', true) RETURNING id
      ), b AS (
        INSERT INTO integration_bindings (connection_id, project_id, provider, role, active, config)
        SELECT c.id, ${projectId}::uuid, 'rocketchat', 'service', true, '{"provider":"rocketchat"}'::jsonb
          FROM c RETURNING id, connection_id
      ), r AS (
        INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, principal_user_id)
        SELECT ${projectId}::uuid, b.id, b.connection_id, 'kept-room', ${ownerId}::uuid FROM b RETURNING id
      )
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input)
      SELECT r.id, ${projectId}::uuid, 'th-answered', 'reply', 'core', '{}'::jsonb FROM r
      RETURNING created_at`)) as unknown as Array<{ created_at: string }>;
    const after = await owed();
    const written = Date.parse(String(row?.created_at));
    if (Date.parse(after.body.composedAt) > written) return;
    expect(after.body.composedAt).toBe(kept.body.composedAt);
    expect(after.timing).toMatch(/owed-room-asks;dur=[\d.]+;desc="[1-9]/);
    expect(after.timing).not.toMatch(/owed-standings;/);
  }, 300_000);

  it('a decision starts the composing: a read seconds after it sends no composing statement (r14)', async () => {
    await owed();
    for (const wait of [1_000, 3_000, 10_000]) {
      const decidedAt = await decide();
      await new Promise((r) => setTimeout(r, wait));
      const read = await owed();
      if (process.env.OWED_SCALE_OUT)
        appendFileSync(process.env.OWED_SCALE_OUT, `read ${wait} ms after a decision\n`);
      expect(read.statements).toBeLessThanOrEqual(KEPT_STATEMENTS);
      if (wait > 3_000) expect(Date.parse(read.body.composedAt)).toBeGreaterThan(decidedAt);
    }
  }, 300_000);
});

describe('the master-session routes a box waits 15 s on (ISS-2304 c3)', () => {
  it('registers a live master, and answers its verdict, with nothing kept and from the keep, in bounded statements, rows and steps', async () => {
    const register = { projectId, name: 'master', maxJobPanes: 3, maxSubagents: 3 };
    await startQueue();
    await fromBox('', register);
    const again = await fromBox('', register);
    expect(again.statements, again.timing).toBeLessThanOrEqual(REGISTER_STATEMENTS);

    resetOwedCache();
    const verdict = () =>
      fromBox('/verdict', { projectId, runnerId: box.runnerId, facts: paneFacts });
    const nothingKept = await verdict();
    expect(nothingKept.statements, nothingKept.timing).toBeLessThanOrEqual(VERDICT_STATEMENTS);
    expect(nothingKept.rows, nothingKept.timing).toBeLessThanOrEqual(VERDICT_ROWS);
    expect(nothingKept.ms, nothingKept.timing).toBeLessThan(1_000);
    for (let tries = 0; (await verdict()).answer.work?.digest === 'pending'; tries++) {
      expect(tries, 'the first composition never landed').toBeLessThan(120);
      await new Promise((r) => setTimeout(r, 500));
    }
    const kept = await verdict();
    expect(kept.statements, kept.timing).toBeLessThanOrEqual(VERDICT_STATEMENTS);
    expect(kept.rows, kept.timing).toBeLessThanOrEqual(VERDICT_ROWS);
    const depth = await statementDepths(verdict, 40);
    expect(depth.request).toBeLessThanOrEqual(VERDICT_STEPS);
  }, 300_000);
});

describe('the owed read in the minutes after a restart and a burst of writes (ISS-2304 c2, ISS-2344 c3)', () => {
  it('answers a cold read under 2 s and a warm read under 1 s while every kept box composes again behind the burst', async () => {
    resetOwedCache();
    const cold = await owed();
    await Promise.all(boxes.map((b) => readMasterWorkForVerdict(b, projectId, null, false)));
    await new Promise((r) => setTimeout(r, 3_000));
    const reads: number[] = [];
    for (let burst = 0; burst < 3; burst++) {
      for (let w = 0; w < 6; w++) {
        await decide();
        await new Promise((r) => setTimeout(r, 250));
      }
      await new Promise((r) => setTimeout(r, 1_200));
      reads.push((await owed()).ms);
    }
    await new Promise((r) => setTimeout(r, 8_000));
    const warm = await owed();
    expect(cold.ms).toBeLessThan(2_000);
    expect(Math.max(...reads), `reads behind the bursts: ${reads.join(', ')} ms`).toBeLessThan(
      2_000,
    );
    expect(warm.ms).toBeLessThan(1_000);
  }, 300_000);
});
