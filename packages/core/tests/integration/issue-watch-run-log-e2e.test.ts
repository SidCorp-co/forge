/**
 * A watch reads a SidCorp Auto workflow's run log (ISS-2283 c47-c53, from ISS-2295 c1-c7). The
 * platform is stubbed at its run-log reader (`integrations/autoflow/runs.ts`); the binding, the store
 * lookup, the watch door, the settle pass and the scrubber are the real ones. Saved with the workflow
 * code (c47); an expected step records a pass citing run and step (c48); a bad step reopens the issue
 * citing them (c49); a log unreadable by the deadline says why (c50); a project with no connection or
 * a workflow its store does not hold is refused by name, nothing saved (c51); a cited excerpt carries
 * no credential or customer data (c52).
 *
 * @direct-test-of packages/core/src/issues/watches/watch-runs.ts
 * @direct-test-of packages/core/src/integrations/workflow-run-log.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';

type Read<T> = { ok: true; value: T } | { ok: false; reason: string };
interface StubRun {
  id: string;
  startedAt: string;
  status: string;
  steps: Array<{ seq: number; node: string; status: string; text: string }>;
}

const stub = vi.hoisted(() => ({
  codes: { ok: true, value: ['order_sync'] } as Read<string[]>,
  runs: { ok: true, value: [] } as Read<StubRun[]>,
  asked: [] as Array<{ workflow: string; since: Date; config: Record<string, unknown> }>,
}));

vi.mock('../../src/integrations/autoflow/runs.js', () => ({
  autoflowWorkflowRunLog: {
    label: 'SidCorp Auto',
    workflowCodes: async () => stub.codes,
    runsSince: async (args: { workflow: string; since: Date; config: Record<string, unknown> }) => {
      stub.asked.push({ workflow: args.workflow, since: args.since, config: args.config });
      return stub.runs;
    },
  },
}));

let token = '';
let userId = '';
let connected = '';
let bare = '';
let seq = 0;
let settle: typeof import('../../src/issues/watches/watch-settle.js');

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  settle = await import('../../src/issues/watches/watch-settle.js');
  await startQueue();
  const user = await createTestUser({ verified: true });
  userId = user.id;
  token = await userToken(user.id);
  connected = (await createTestProject(user.id)).id;
  bare = (await createTestProject(user.id)).id;
  for (const p of [connected, bare]) await addProjectMember(p, user.id, 'admin');
  const connectionId = randomUUID();
  await rows(sql`INSERT INTO integration_connections (id, owner_type, owner_id, provider, config)
    VALUES (${connectionId}, 'user', ${userId}, 'autoflow', '{}'::jsonb)`);
  await rows(sql`
    INSERT INTO integration_bindings (project_id, connection_id, provider, role, config, label)
    VALUES (${connected}, ${connectionId}, 'autoflow', 'service', '{"shop":"mowment"}'::jsonb, 'store')`);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(() => {
  stub.codes = { ok: true, value: ['order_sync', 'abandoned_cart'] };
  stub.runs = { ok: true, value: [] };
  stub.asked = [];
});

const closedIssue = async (projectId = connected) => {
  seq += 1;
  return createTestIssue(projectId, userId, seq, {
    status: 'closed',
    createdAt: new Date(),
    mergedAt: new Date(),
  });
};

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

const watch = async (issueId: string, over: Doc = {}) =>
  api(token, 'POST', `/api/issues/${issueId}/watches`, {
    source: 'workflow_runs',
    scope: { workflow: 'order_sync' },
    expectedPattern: 'synced \\d+ orders',
    badPattern: 'status code 5\\d\\d',
    deadline: inAnHour(),
    criterion: 3,
    ...over,
  });

const stored = async (id: string) =>
  (await rows<Doc>(sql`SELECT * FROM issue_watches WHERE id = ${id}`))[0] as Doc;
const statusOf = async (id: string) =>
  (await rows<{ status: string }>(sql`SELECT status FROM issues WHERE id = ${id}`))[0]?.status;
const saidOn = async (id: string) =>
  (await rows<{ body: string }>(sql`SELECT body FROM comments WHERE issue_id = ${id}`))
    .map((r) => r.body)
    .join('\n');
const codesOf = (r: { body: unknown }): string[] =>
  (((r.body as Doc).error?.refusals ?? []) as Doc[]).map((x) => String(x.code));

const run = (id: string, steps: StubRun['steps']): StubRun => ({
  id,
  startedAt: new Date().toISOString(),
  status: 'succeeded',
  steps,
});

describe('c47: a watch on a SidCorp Auto workflow run log is saved', () => {
  it('stores the workflow code, both patterns and the deadline, and names the store found', async () => {
    const issue = await closedIssue();
    const res = await watch(issue.id);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const row = await stored((res.body as Doc).id);
    expect(row).toMatchObject({
      source: 'workflow_runs',
      scope: { workflow: 'order_sync', shop: 'mowment' },
      expected_pattern: 'synced \\d+ orders',
      bad_pattern: 'status code 5\\d\\d',
      status: 'open',
    });
    const listed = (await api(token, 'GET', `/api/issues/${issue.id}/watches`)).body as Doc;
    expect(listed.sources).toContain('workflow_runs');
  });
});

describe('c51: no connection, or a workflow the store does not hold, is refused by name', () => {
  it.each([
    ['a project with no SidCorp Auto connection', 'bare', {}, 'WATCH_RUN_LOG_NOT_CONNECTED'],
    [
      'a workflow absent from the connected store',
      'connected',
      { scope: { workflow: 'no_such_flow' } },
      'WATCH_WORKFLOW_UNKNOWN',
    ],
    ['a run-log watch naming no workflow', 'connected', { scope: {} }, 'WATCH_SCOPE_INVALID'],
  ])('refuses %s, and saves nothing', async (_name, where, over, code) => {
    const issue = await closedIssue(where === 'bare' ? bare : connected);
    const res = await watch(issue.id, over);
    expect(res.status).toBe(422);
    expect(codesOf(res)).toEqual([code]);
    expect(await rows(sql`SELECT 1 FROM issue_watches WHERE issue_id = ${issue.id}`)).toHaveLength(
      0,
    );
  });

  it('names the workflows the store does hold', async () => {
    const res = await watch((await closedIssue()).id, { scope: { workflow: 'no_such_flow' } });
    expect(JSON.stringify(res.body)).toContain('order_sync');
  });

  it('refuses a store whose workflows cannot be read, saying why', async () => {
    stub.codes = { ok: false, reason: 'unauthorized: token expired' };
    const issue = await closedIssue();
    const res = await watch(issue.id);
    expect(codesOf(res)).toEqual(['WATCH_RUN_LOG_UNREADABLE']);
    expect(JSON.stringify(res.body)).toContain('token expired');
    expect(await rows(sql`SELECT 1 FROM issue_watches WHERE issue_id = ${issue.id}`)).toHaveLength(
      0,
    );
  });
});

describe('each outcome over the run log, by a planted run', () => {
  it('c48: an expected step records a pass citing its run and step, reading from when it was armed', async () => {
    const issue = await closedIssue();
    const id = ((await watch(issue.id)).body as Doc).id;
    stub.runs = {
      ok: true,
      value: [
        run('501', [
          { seq: 1, node: 'fetch', status: 'succeeded', text: 'fetch ok' },
          { seq: 3, node: 'sync', status: 'succeeded', text: 'sync synced 12 orders' },
        ]),
      ],
    };
    await settle.settleWatches();
    const row = await stored(id);
    expect(row.status).toBe('passed');
    expect(row.evidence).toEqual([expect.objectContaining({ run: '501', step: 3 })]);
    expect(await saidOn(issue.id)).toContain('run 501 step 3');
    expect(await statusOf(issue.id)).toBe('closed');
    expect(stub.asked[0]).toMatchObject({ workflow: 'order_sync', config: { shop: 'mowment' } });
    expect(stub.asked[0]?.since.toISOString()).toBe(new Date(row.since).toISOString());
  });

  it('c49: a bad step reopens the issue citing its run and step, over an expected one', async () => {
    const issue = await closedIssue();
    const id = ((await watch(issue.id)).body as Doc).id;
    stub.runs = {
      ok: true,
      value: [
        run('777', [
          { seq: 1, node: 'sync', status: 'succeeded', text: 'synced 3 orders' },
          { seq: 2, node: 'push', status: 'failed', text: 'push failed status code 502' },
        ]),
      ],
    };
    await settle.settleWatches();
    const row = await stored(id);
    expect(row.status).toBe('tripped');
    expect(row.evidence).toEqual([expect.objectContaining({ run: '777', step: 2 })]);
    expect(await statusOf(issue.id)).toBe('reopen');
    expect(await saidOn(issue.id)).toContain('run 777 step 2');
  });

  it('c50: a log unreadable by the deadline says why, never "nothing observed"', async () => {
    const issue = await closedIssue();
    const id = ((await watch(issue.id)).body as Doc).id;
    stub.runs = { ok: false, reason: 'unauthorized: token expired' };
    await settle.settleWatches();
    expect(await stored(id)).toMatchObject({
      status: 'open',
      unread_reason: 'unauthorized: token expired',
    });
    const late = new Date(Date.now() + 2 * 3_600_000);
    await settle.settleWatches(late);
    expect(await stored(id)).toMatchObject({
      status: 'unwitnessed',
      unread_reason: 'unauthorized: token expired',
    });
    const line = await settle.unwitnessedWatchLine(
      new Date(late.getTime() - 60_000),
      new Date(late.getTime() + 60_000),
      connected,
    );
    expect(line).toContain('could not read');
    expect(line).toContain('token expired');
    expect(line).not.toContain('nothing observed');
  });

  it('c50: a read that recovers before the deadline clears the reason', async () => {
    const issue = await closedIssue();
    const id = ((await watch(issue.id)).body as Doc).id;
    stub.runs = { ok: false, reason: 'http_502' };
    await settle.settleWatches();
    stub.runs = { ok: true, value: [] };
    await settle.settleWatches();
    expect(await stored(id)).toMatchObject({ status: 'open', unread_reason: null });
  });

  it('c52: a cited step excerpt carries no credential or customer personal data', async () => {
    const issue = await closedIssue();
    const id = ((await watch(issue.id)).body as Doc).id;
    const secret = `sat_${'a1b2c3d4'.repeat(5)}`;
    stub.runs = {
      ok: true,
      value: [
        run('900', [
          {
            seq: 4,
            node: 'notify',
            status: 'failed',
            text: `Authorization: Bearer ${secret} to khach.hang@example.com phone 0912 345 678 status code 503`,
          },
        ]),
      ],
    };
    await settle.settleWatches();
    const row = await stored(id);
    expect(row.status).toBe('tripped');
    const kept = JSON.stringify(row.evidence) + (await saidOn(issue.id));
    expect(kept).toContain('status code 503');
    for (const leaked of [secret, 'khach.hang@example.com', '0912 345 678']) {
      expect(kept).not.toContain(leaked);
    }
  });
});
