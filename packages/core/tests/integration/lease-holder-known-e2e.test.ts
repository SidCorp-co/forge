/**
 * @direct-test-of packages/core/src/issues/lease-holder.ts
 */
// ISS-2410 c6: a token bound to no box leased under any word, and a box under a word it once stored.
// A caller bound to no box leases under its own seat, `user:<its account id>`, which the project's
// lease-seat door names, and a chat turn's token holds what another turn of its person took.

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { CHAT_TURN_MENU } from '../../src/credentials/turn-credential.js';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';

const HOLDER = 'forge-master-sid-xeon-1';
const LIFECYCLE = { 'X-Forge-Lifecycle': '10' };
const world = { projectId: '', ownerId: '', owner: '', box: '', boxPat: '', otherBox: '' };

async function seedWorld(): Promise<void> {
  const { mintPat } = await import('../../src/credentials/pat.js');
  await truncateAll();
  world.ownerId = (await createTestUser({ verified: true })).id;
  world.projectId = (await createTestProject(world.ownerId)).id;
  await addProjectMember(world.projectId, world.ownerId, 'admin');
  world.owner = await userToken(world.ownerId);
  const agent = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(world.projectId, agent, 'member');
  world.box = await createTestDevice(world.ownerId, { name: 'sid-xeon-1-dev' });
  world.otherBox = await createTestDevice(world.ownerId);
  const minted = await mintPat({
    permissions: ['*'],
    userId: agent,
    name: `workspace:${world.box}:${world.projectId}`,
    deviceId: world.box,
    projectIds: [world.projectId],
    onBehalfOf: world.ownerId,
  });
  world.boxPat = minted.plaintext;
}

const call = (token: string, method: 'POST' | 'PATCH', path: string, body: unknown) =>
  api(token, method, path, body, LIFECYCLE);

const codeOf = (body: unknown) => {
  const b = body as { error?: { code?: string; refusals?: Array<{ code: string }> } };
  return b.error?.refusals?.[0]?.code ?? b.error?.code ?? null;
};

const textOf = (body: unknown) => JSON.stringify(body);

const lease = (holder: string, minutes = 60) => ({
  sessionContext: { lease: { holder, renewedAt: new Date().toISOString(), minutes } },
});

const move = (issueId: string, token: string, toStatus: string) =>
  call(token, 'POST', `/api/issues/${issueId}/transition`, { toStatus, reason: 'take it' });

async function iss8(): Promise<string> {
  const { id } = await createTestIssue(world.projectId, world.ownerId, 8, {
    status: 'reopen',
    createdAt: new Date(),
  });
  return id;
}

async function statusOf(issueId: string): Promise<string | undefined> {
  const [row] = [
    ...(await db.execute(sql`SELECT status FROM issues WHERE id = ${issueId}`)),
  ] as unknown as Array<{ status: string }>;
  return row?.status;
}

async function boxlessToken(kind: 'human' | 'agent'): Promise<{ person: string; token: string }> {
  const person = (await createTestUser({ kind, verified: true })).id;
  await addProjectMember(world.projectId, person, 'member');
  return { person, token: await tokenOf(person, 'cli', ['*']) };
}

async function tokenOf(userId: string, name: string, permissions: string[]): Promise<string> {
  const { mintPat } = await import('../../src/credentials/pat.js');
  const minted = await mintPat({
    userId,
    name,
    projectIds: [world.projectId],
    boundProjectId: world.projectId,
    permissions: permissions as [string, ...string[]],
  });
  return minted.plaintext;
}

const seatDoor = (token: string) =>
  api(token, 'GET', `/api/projects/${world.projectId}/lease-seat`);

async function openChatSession(userId: string): Promise<string> {
  const runId = randomUUID();
  const sessionId = randomUUID();
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, metadata)
    VALUES (${runId}, ${world.projectId}, 'interactive', 'running', '{}'::jsonb)`);
  await db.execute(sql`
    INSERT INTO agent_sessions (id, project_id, user_id, pipeline_run_id, kind, status)
    VALUES (${sessionId}, ${world.projectId}, ${userId}, ${runId}, 'chat', 'idle')`);
  return sessionId;
}

let storedSeq = 30;
async function storedLongAgo(holder: string, daysAgo: number, device = world.box): Promise<void> {
  storedSeq += 1;
  const { id } = await createTestIssue(world.projectId, world.ownerId, storedSeq, {
    status: 'dropped',
    createdAt: new Date(),
  });
  const at = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
  const stored = { holder, renewedAt: at, minutes: 60 };
  await db.execute(sql`
    INSERT INTO issue_work_state (issue_id, lease, lease_device_id)
    VALUES (${id}, ${JSON.stringify(stored)}::jsonb, ${device})`);
}
describe('a lease names a holder core knows, whoever writes it', () => {
  beforeEach(seedWorld);

  it('c6: refuses a caller bound to no box a word that names nothing, and the issue stays put', async () => {
    const id = await iss8();
    const person = (await boxlessToken('human')).token;
    const agent = (await boxlessToken('agent')).token;
    for (const [who, token] of [
      ['person', person],
      ['agent', agent],
      ['signed-in owner', world.owner],
    ] as const) {
      for (const holder of ['builder-limit-reached', randomUUID(), HOLDER]) {
        const res = await call(token, 'PATCH', `/api/issues/${id}`, lease(holder));
        expect([res.status, codeOf(res.body)], `${who} ${holder}`).toEqual([
          422,
          'LEASE_HOLDER_UNKNOWN',
        ]);
        const said = textOf(res.body);
        expect(said).toContain('open session');
        expect(said).toContain('bound to no box');
        expect(said).toMatch(/your own seat `user:[0-9a-f-]{36}`/);
      }
      expect(codeOf((await move(id, token, 'in_progress')).body), who).toBe('NO_HOLDER');
    }
    expect(await statusOf(id)).toBe('reopen');
  });

  it('c6: refuses a box a word it once stored on another issue, which names nothing by that alone', async () => {
    const id = await iss8();
    await storedLongAgo('builder-limit-reached', 30);
    const reused = await call(
      world.boxPat,
      'PATCH',
      `/api/issues/${id}`,
      lease('builder-limit-reached'),
    );
    expect([reused.status, codeOf(reused.body)], textOf(reused.body)).toEqual([
      422,
      'LEASE_HOLDER_UNKNOWN',
    ]);
    expect(textOf(reused.body)).toContain(`\`${HOLDER}\``);
    await storedLongAgo('orchestrator', 30, world.otherBox);
    const masterRun = randomUUID();
    await db.execute(sql`
      INSERT INTO pipeline_runs (id, project_id, kind, status, metadata)
      VALUES (${masterRun}, ${world.projectId}, 'system', 'running', '{}'::jsonb)`);
    await db.execute(sql`
      INSERT INTO agent_sessions (project_id, device_id, pipeline_run_id, kind, status)
      VALUES (${world.projectId}, ${world.otherBox}, ${masterRun}, 'master', 'running')`);
    const masters = await call(world.boxPat, 'PATCH', `/api/issues/${id}`, lease('orchestrator'));
    expect([masters.status, codeOf(masters.body)], textOf(masters.body)).toEqual([
      422,
      'LEASE_HOLDER_UNKNOWN',
    ]);
    expect((await move(id, world.boxPat, 'in_progress')).status).toBe(409);
    expect(await statusOf(id)).toBe('reopen');
  });

  it("c4: a person's session lease is taken and moved with that person's token", async () => {
    const { person, token } = await boxlessToken('human');
    const session = await openChatSession(person);
    const id = await iss8();
    const took = await call(token, 'PATCH', `/api/issues/${id}`, lease(session));
    expect(took.status, textOf(took.body)).toBe(200);
    const moved = await move(id, token, 'in_progress');
    expect(moved.status, textOf(moved.body)).toBe(200);
  });

  it("c6: a caller bound to no box leases under the seat its project's door names, and no one else's", async () => {
    const { person, token } = await boxlessToken('human');
    const other = await boxlessToken('agent');
    const door = await seatDoor(token);
    expect(door.status, textOf(door.body)).toBe(200);
    const seat = `user:${person}`;
    expect(door.body).toEqual({ seat, box: false, seats: [seat] });
    const id = await iss8();
    const foreign = await call(other.token, 'PATCH', `/api/issues/${id}`, lease(seat));
    expect([foreign.status, codeOf(foreign.body)], textOf(foreign.body)).toEqual([
      422,
      'LEASE_HOLDER_UNKNOWN',
    ]);
    expect(textOf(foreign.body)).toContain(`user:${other.person}`);
    const took = await call(token, 'PATCH', `/api/issues/${id}`, lease(seat));
    expect(took.status, textOf(took.body)).toBe(200);
    expect(codeOf((await move(id, other.token, 'in_progress')).body)).toBe('NOT_THE_HOLDER');
    const moved = await move(id, token, 'in_progress');
    expect(moved.status, textOf(moved.body)).toBe(200);
  });

  it("c6: a box's door names its own seats and no account's, and its write under an account's seat is refused", async () => {
    const door = await seatDoor(world.boxPat);
    expect(door.status, textOf(door.body)).toBe(200);
    expect(door.body).toEqual({
      seat: null,
      box: true,
      seats: [HOLDER, 'forge-master-sid-xeon-1-dev'],
    });
    const id = await iss8();
    const res = await call(
      world.boxPat,
      'PATCH',
      `/api/issues/${id}`,
      lease(`user:${world.ownerId}`),
    );
    expect([res.status, codeOf(res.body)], textOf(res.body)).toEqual([422, 'LEASE_HOLDER_UNKNOWN']);
  });

  it("c6: a chat turn's write takes its person's seat, and the person's next turn moves the issue", async () => {
    const { person } = await boxlessToken('human');
    const turn = (n: number) => tokenOf(person, `chat-turn-${n}`, [...CHAT_TURN_MENU]);
    const id = await iss8();
    const first = await turn(1);
    const took = await call(first, 'PATCH', `/api/issues/${id}`, lease(`user:${person}`));
    expect(took.status, textOf(took.body)).toBe(200);
    const stray = await call(first, 'PATCH', `/api/issues/${id}`, lease(`chat-${world.projectId}`));
    expect(codeOf(stray.body), textOf(stray.body)).toBe('LEASE_HOLDER_UNKNOWN');
    const moved = await move(id, await turn(2), 'in_progress');
    expect(moved.status, textOf(moved.body)).toBe(200);
  });
});
