/**
 * A run a master declared holds its issue through the lease on the issue's work state, and that run
 * makes the moves the issue machine gives "the run holding the issue". Planted from adminhub-api
 * ISS-8 on dev, 2026-10-23: the master claimed ISS-8 as `adminhub-j5011-20261023` from its box, the
 * run moved it reopen → in_progress under that lease, and its move to awaiting_release was refused
 * NOT_THE_HOLDER, "no run session holds it while the caller is device c04dcd83", because that guard
 * read only the fleet leases run sessions take. The orchestrator moved it by hand.
 *
 * The box's credential here is an agent account with the member role, as the box's is: it holds
 * neither `releases.approve` nor `project.admin`, so only being the holder lets it through.
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { replaceCriteria } from '../../src/issues/criteria/service.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestRunSession,
  createTestUser,
  seedIssueStatus,
  truncateAll,
} from '../helpers/factories.js';

/** The box's own seat: its master leases under it, as `forge-master-sid-xeon-1` does from `sid-xeon-1-dev`. */
const HOLDER = 'forge-master-sid-xeon-1';
const SHA = 'ad'.repeat(20);
const LIFECYCLE = { 'X-Forge-Lifecycle': '10' };

const world = {
  projectId: '',
  ownerId: '',
  owner: '',
  box: '',
  boxPat: '',
  otherBox: '',
  otherPat: '',
};

async function boxPat(userId: string, deviceId: string, ownerId: string): Promise<string> {
  const { mintPat } = await import('../../src/credentials/pat.js');
  return (
    await mintPat({
      permissions: ['*'],
      userId,
      name: `workspace:${deviceId}:${world.projectId}`,
      deviceId,
      projectIds: [world.projectId],
      onBehalfOf: ownerId,
    })
  ).plaintext;
}

async function seedWorld(): Promise<void> {
  await truncateAll();
  world.ownerId = (await createTestUser({ verified: true })).id;
  world.projectId = (await createTestProject(world.ownerId)).id;
  await addProjectMember(world.projectId, world.ownerId, 'admin');
  world.owner = await userToken(world.ownerId);
  const agent = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(world.projectId, agent, 'member');
  world.box = await createTestDevice(world.ownerId, { name: 'sid-xeon-1-dev' });
  world.otherBox = await createTestDevice(world.ownerId);
  world.boxPat = await boxPat(agent, world.box, world.ownerId);
  world.otherPat = await boxPat(agent, world.otherBox, world.ownerId);
}

const call = (token: string, method: 'POST' | 'PATCH', path: string, body: unknown) =>
  api(token, method, path, body, LIFECYCLE);

const codeOf = (body: unknown) => {
  const b = body as { error?: { code?: string; refusals?: Array<{ code: string }> } };
  return b.error?.refusals?.[0]?.code ?? b.error?.code ?? null;
};

/** The master's claim from its box: the lease the run then works under, read back as sent. */
async function declare(issueId: string, token: string, minutes = 60): Promise<void> {
  const lease = { holder: HOLDER, renewedAt: new Date().toISOString(), minutes };
  const res = await call(token, 'PATCH', `/api/issues/${issueId}`, { sessionContext: { lease } });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const [read] = [
    ...(await db.execute(
      sql`SELECT issue_session_context(id, session_context) AS sc FROM issues WHERE id = ${issueId}`,
    )),
  ] as unknown as Array<{ sc: unknown }>;
  expect(read?.sc).toEqual({ lease });
}

const move = (issueId: string, token: string, toStatus: string) =>
  call(token, 'POST', `/api/issues/${issueId}/transition`, {
    toStatus,
    reason: 'every criterion passes at the head the run judged',
  });

async function iss8(): Promise<string> {
  const { id } = await createTestIssue(world.projectId, world.ownerId, 8, {
    status: 'reopen',
    createdAt: new Date(),
  });
  return id;
}

async function iss8b(): Promise<string> {
  const { id } = await createTestIssue(world.projectId, world.ownerId, 9, {
    status: 'reopen',
    createdAt: new Date(),
  });
  return id;
}

async function merged(issueId: string): Promise<void> {
  await db.execute(
    sql`UPDATE issues SET merged_at = now(), merged_commit_sha = ${SHA},
          release_notes = '{"section":"Skip","userFacing":"Nothing a user sees."}'::jsonb
        WHERE id = ${issueId}`,
  );
  // a live criterion stands before awaiting_release (ISS-1748); unjudged, it is a watch and holds no close
  await replaceCriteria(issueId, [{ n: 1, statement: 'the change holds on the running build' }]);
}

async function finish(issueId: string, token: string) {
  await seedIssueStatus(issueId, 'awaiting_release');
  return move(issueId, token, 'closed');
}

async function statusOf(issueId: string): Promise<string | undefined> {
  const [row] = [
    ...(await db.execute(sql`SELECT status FROM issues WHERE id = ${issueId}`)),
  ] as unknown as Array<{ status: string }>;
  return row?.status;
}

describe('a declared run is the run holding its issue', () => {
  beforeEach(seedWorld);

  it('moves ISS-8 reopen → in_progress → closed from the box that declared it', async () => {
    const id = await iss8();
    await declare(id, world.boxPat);
    const taken = await move(id, world.boxPat, 'in_progress');
    expect(taken.status, JSON.stringify(taken.body)).toBe(200);
    await merged(id);
    const released = await finish(id, world.boxPat);
    expect([released.status, codeOf(released.body)], JSON.stringify(released.body)).toEqual([
      200,
      null,
    ]);
    expect(await statusOf(id)).toBe('closed');
  });

  it('stays the holder when a person rewrites the lease it declared', async () => {
    const id = await iss8();
    await declare(id, world.boxPat);
    expect((await move(id, world.boxPat, 'in_progress')).status).toBe(200);
    await declare(id, world.owner, 30);
    await merged(id);
    const released = await finish(id, world.boxPat);
    expect([released.status, codeOf(released.body)], JSON.stringify(released.body)).toEqual([
      200,
      null,
    ]);
  });

  it('refuses another box by name, naming the declared run and the box it was declared from', async () => {
    const id = await iss8();
    await declare(id, world.boxPat);
    expect((await move(id, world.boxPat, 'in_progress')).status).toBe(200);
    await merged(id);
    const refused = await finish(id, world.otherPat);
    expect([refused.status, codeOf(refused.body)]).toEqual([403, 'NOT_THE_HOLDER']);
    const text = JSON.stringify(refused.body);
    expect(text).toContain(HOLDER);
    expect(text).toContain(world.box);
    expect(text).toContain(world.otherBox);
    expect(await statusOf(id)).toBe('awaiting_release');
  });

  it('refuses the declaring box once its lease has lapsed', async () => {
    const id = await iss8();
    await declare(id, world.boxPat);
    expect((await move(id, world.boxPat, 'in_progress')).status).toBe(200);
    await merged(id);
    await db.execute(sql`
      UPDATE issue_work_state
         SET lease = jsonb_set(lease, '{renewedAt}', to_jsonb((now() - interval '2 hours')::text))
       WHERE issue_id = ${id}`);
    const refused = await finish(id, world.boxPat);
    expect([refused.status, codeOf(refused.body)]).toEqual([403, 'NOT_THE_HOLDER']);
  });

  it('refuses a run whose run session has ended, though its fleet lease row is still there', async () => {
    const id = await iss8();
    const sessionId = randomUUID();
    const runId = randomUUID();
    await db.execute(sql`
      INSERT INTO pipeline_runs (id, project_id, kind, status, metadata)
      VALUES (${runId}, ${world.projectId}, 'system', 'completed', '{}'::jsonb)`);
    await db.execute(sql`
      INSERT INTO agent_sessions (id, project_id, device_id, pipeline_run_id, kind, status)
      VALUES (${sessionId}, ${world.projectId}, ${world.box}, ${runId}, 'run_session', 'completed')`);
    await db.execute(sql`
      INSERT INTO issue_leases (project_id, issue_key, device_id, session_id, run_id)
      VALUES (${world.projectId}, 'ISS-8', ${world.box}, ${sessionId}, ${runId})`);
    await seedIssueStatus(id, 'in_progress');
    await merged(id);
    const refused = await finish(id, world.boxPat);
    expect([refused.status, codeOf(refused.body)]).toEqual([403, 'NOT_THE_HOLDER']);
  });
});

// A master whose run is closed, so its judges' verdicts count, owes the move itself and found no way
// through: NOT_THE_HOLDER said only "no run holds it" (coordinator, 2026-10-30). Where nobody holds
// the issue the refusal names the claim door, and following it moves the issue and lets it go.
describe('an issue nobody holds names the claim door on its refusal', () => {
  beforeEach(seedWorld);

  const detailOf = (body: unknown) =>
    ((body as { error?: { refusals?: Array<{ detail: string }> } }).error?.refusals ?? [])
      .map((r) => r.detail)
      .join(' | ');

  it('names the claim, the move and the hand-back on NOT_THE_HOLDER, and that sequence moves it', async () => {
    const id = await iss8();
    await seedIssueStatus(id, 'in_progress');
    await merged(id);
    const refused = await finish(id, world.boxPat);
    expect([refused.status, codeOf(refused.body)]).toEqual([403, 'NOT_THE_HOLDER']);
    const said = detailOf(refused.body);
    expect(said).toContain('no run holds it');
    expect(said).toContain(
      `Nobody holds it, so claim it first: write its lease (PATCH /api/issues/${id}`,
    );
    expect(said).toContain(
      'make the move, then hand it back by writing that lease again with minutes 1',
    );

    await declare(id, world.boxPat);
    const moved = await finish(id, world.boxPat);
    expect([moved.status, codeOf(moved.body)], JSON.stringify(moved.body)).toEqual([200, null]);
    await declare(id, world.boxPat, 1);
    expect(await statusOf(id)).toBe('closed');
  });

  it('names the same door on NO_HOLDER, for a claim into in_progress', async () => {
    const id = await iss8();
    const refused = await move(id, world.boxPat, 'in_progress');
    expect(codeOf(refused.body)).toBe('NO_HOLDER');
    expect(detailOf(refused.body)).toContain(`write its lease (PATCH /api/issues/${id}`);
  });

  it('keeps naming the holding run where one holds it', async () => {
    const id = await iss8();
    await declare(id, world.boxPat);
    expect((await move(id, world.boxPat, 'in_progress')).status).toBe(200);
    await merged(id);
    const refused = await finish(id, world.otherPat);
    expect(codeOf(refused.body)).toBe('NOT_THE_HOLDER');
    const said = detailOf(refused.body);
    expect(said).toContain('Make the move from the holding run');
    expect(said).not.toContain('Nobody holds it');
  });
});

const GALEWSHOT = 'run declare refused: the builder limit is reached (3 of 3), nothing declared';
const lease = (holder: string, minutes = 60) => ({
  sessionContext: { lease: { holder, renewedAt: new Date().toISOString(), minutes } },
});
const textOf = (body: unknown) => JSON.stringify(body);

async function openRun(device: string, keys: string[], boxRunId: string): Promise<string> {
  const runId = await createTestRunSession(world.projectId, device, new Date(), null);
  await db.execute(sql`
    UPDATE pipeline_runs SET metadata = ${JSON.stringify({ boxRunId, runIssues: keys, runGroup: keys })}::jsonb
     WHERE id = ${runId}`);
  return runId;
}

async function endRun(runId: string): Promise<void> {
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  await withKernelMarker(db, (tx) =>
    tx.execute(
      sql`UPDATE agent_sessions SET status = 'completed' WHERE pipeline_run_id = ${runId}`,
    ),
  );
}

async function plantLease(issueId: string, holder: string): Promise<void> {
  const planted = { holder, renewedAt: new Date().toISOString(), minutes: 600 };
  await db.execute(sql`
    INSERT INTO issue_work_state (issue_id, lease, lease_device_id)
    VALUES (${issueId}, ${JSON.stringify(planted)}::jsonb, ${world.box})
    ON CONFLICT (issue_id) DO UPDATE SET lease = EXCLUDED.lease, lease_device_id = EXCLUDED.lease_device_id`);
}

describe('a lease names a holder core knows, and a call names a run that is open', () => {
  beforeEach(seedWorld);

  it('c1: refuses a refusal message as holder by name, naming the holders that are valid', async () => {
    const id = await iss8();
    const res = await call(world.boxPat, 'PATCH', `/api/issues/${id}`, lease(GALEWSHOT));
    expect([res.status, codeOf(res.body)], textOf(res.body)).toEqual([422, 'LEASE_HOLDER_UNKNOWN']);
    const said = textOf(res.body);
    expect(said).toContain('declared run');
    expect(said).toContain('seat');
    expect((await move(id, world.boxPat, 'in_progress')).status).toBe(409);
    expect(await statusOf(id)).toBe('reopen');
  });

  it("c1: refuses a box's lease under a word that is not its own seat, naming the seat it holds", async () => {
    const id = await iss8();
    const otherSeat = 'forge-master-sid-xeon-2';
    for (const holder of ['builder-limit-reached', randomUUID(), otherSeat]) {
      const res = await call(world.boxPat, 'PATCH', `/api/issues/${id}`, lease(holder));
      expect([res.status, codeOf(res.body)], holder).toEqual([422, 'LEASE_HOLDER_UNKNOWN']);
      expect(textOf(res.body)).toContain(`\`${HOLDER}\``);
    }
    expect((await move(id, world.boxPat, 'in_progress')).status).toBe(409);
    expect(await statusOf(id)).toBe('reopen');
  });

  it('c1: refuses a holder naming a run that has ended', async () => {
    const id = await iss8();
    const ended = await openRun(world.box, ['ISS-8'], 'ended-run-1');
    await endRun(ended);
    const res = await call(world.boxPat, 'PATCH', `/api/issues/${id}`, lease(ended));
    expect([res.status, codeOf(res.body)], textOf(res.body)).toEqual([422, 'LEASE_HOLDER_UNKNOWN']);
    expect(textOf(res.body)).toContain('ended');
  });

  it('c2: refuses a move into in_progress whose x-forge-run names no declared open run', async () => {
    const id = await iss8();
    await declare(id, world.boxPat);
    const res = await api(
      world.boxPat,
      'POST',
      `/api/issues/${id}/transition`,
      { toStatus: 'in_progress', reason: 'take it' },
      { ...LIFECYCLE, 'x-forge-run': GALEWSHOT },
    );
    expect([res.status, codeOf(res.body)], textOf(res.body)).toEqual([422, 'RUN_HEADER_UNKNOWN']);
    expect(textOf(res.body)).toContain('builder limit');
    expect(await statusOf(id)).toBe('reopen');
    const ended = await openRun(world.box, ['ISS-8'], 'ended-run-2');
    await endRun(ended);
    const write = await api(world.boxPat, 'PATCH', `/api/issues/${id}`, lease(HOLDER), {
      ...LIFECYCLE,
      'x-forge-run': 'ended-run-2',
    });
    expect([write.status, codeOf(write.body)]).toEqual([422, 'RUN_HEADER_UNKNOWN']);
    expect(textOf(write.body)).toContain('ended');
    const person = await api(world.owner, 'PATCH', `/api/issues/${id}`, lease(HOLDER), {
      ...LIFECYCLE,
      'x-forge-run': GALEWSHOT,
    });
    expect([person.status, codeOf(person.body)]).toEqual([422, 'RUN_HEADER_UNKNOWN']);
    expect(textOf(person.body)).toContain('bound to no box');
    const tool = await api(
      world.boxPat,
      'POST',
      '/mcp',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'forge_find', arguments: {} },
      },
      { accept: 'application/json, text/event-stream', 'x-forge-run': GALEWSHOT },
    );
    expect([tool.status, codeOf(tool.body)], textOf(tool.body)).toEqual([
      422,
      'RUN_HEADER_UNKNOWN',
    ]);
  });
});

describe('a move into in_progress is the holding run, session or seat’s, and has a way back', () => {
  beforeEach(seedWorld);

  it('c3: a stored lease naming no holder holds nothing, so the move is refused NO_HOLDER', async () => {
    const id = await iss8();
    await plantLease(id, GALEWSHOT);
    const res = await move(id, world.boxPat, 'in_progress');
    expect([res.status, codeOf(res.body)], textOf(res.body)).toEqual([409, 'NO_HOLDER']);
    expect(await statusOf(id)).toBe('reopen');
  });

  it('c3: a run naming itself holds no lease another run of its box holds', async () => {
    const id = await iss8();
    const holding = await openRun(world.box, ['ISS-9'], 'holding-run');
    await openRun(world.box, ['ISS-10'], 'calling-run');
    const took = await call(world.boxPat, 'PATCH', `/api/issues/${id}`, lease(holding));
    expect(took.status, textOf(took.body)).toBe(200);
    const res = await api(
      world.boxPat,
      'POST',
      `/api/issues/${id}/transition`,
      { toStatus: 'in_progress', reason: 'take it' },
      { ...LIFECYCLE, 'x-forge-run': 'calling-run' },
    );
    expect([res.status, codeOf(res.body)], textOf(res.body)).toEqual([403, 'NOT_THE_HOLDER']);
    const other = await move(id, world.otherPat, 'in_progress');
    expect([other.status, codeOf(other.body)]).toEqual([403, 'NOT_THE_HOLDER']);
    expect(await statusOf(id)).toBe('reopen');
  });

  it("c3: a project admin moves it under another caller's lease, and the move records who overrode whose", async () => {
    const id = await iss8();
    await declare(id, world.boxPat);
    const moved = await move(id, world.owner, 'in_progress');
    expect(moved.status, textOf(moved.body)).toBe(200);
    const notes = (await db.execute(
      sql`SELECT body, author_id FROM comments WHERE issue_id = ${id} AND body LIKE '%under another caller''s lease%'`,
    )) as unknown as Array<{ body: string; author_id: string }>;
    expect(notes).toHaveLength(1);
    expect(notes[0]?.author_id).toBe(world.ownerId);
    expect(notes[0]?.body).toContain(`run \`${HOLDER}\`, declared from device ${world.box}`);
    expect(notes[0]?.body).toMatch(/through `(releases\.approve|project\.admin)` on the project/);
    const own = await iss8b();
    await declare(own, world.boxPat);
    expect((await move(own, world.boxPat, 'in_progress')).status).toBe(200);
    const none = (await db.execute(
      sql`SELECT 1 FROM comments WHERE issue_id = ${own} AND body LIKE '%under another caller''s lease%'`,
    )) as unknown as unknown[];
    expect(none).toHaveLength(0);
  });

  it("c4: a declared run's lease is taken and moved by that run", async () => {
    const id = await iss8();
    await openRun(world.box, ['ISS-8'], 'declared-run-1');
    const asRun = { ...LIFECYCLE, 'x-forge-run': 'declared-run-1' };
    const took = await api(
      world.boxPat,
      'PATCH',
      `/api/issues/${id}`,
      lease('declared-run-1'),
      asRun,
    );
    expect(took.status, textOf(took.body)).toBe(200);
    const moved = await api(
      world.boxPat,
      'POST',
      `/api/issues/${id}/transition`,
      { toStatus: 'in_progress', reason: 'take it' },
      asRun,
    );
    expect(moved.status, textOf(moved.body)).toBe(200);
  });

  it("c4: a master's own seat lease is taken and moved from its box", async () => {
    const id = await iss8();
    const took = await call(
      world.boxPat,
      'PATCH',
      `/api/issues/${id}`,
      lease('forge-master-sid-xeon-1'),
    );
    expect(took.status, textOf(took.body)).toBe(200);
    const moved = await move(id, world.boxPat, 'in_progress');
    expect(moved.status, textOf(moved.body)).toBe(200);
  });

  it("c4: a person's session lease is taken and moved with that person's token", async () => {
    const { mintPat } = await import('../../src/credentials/pat.js');
    const person = (await createTestUser({ verified: true })).id;
    await addProjectMember(world.projectId, person, 'member');
    const token = (
      await mintPat({
        userId: person,
        name: 'cli',
        projectIds: [world.projectId],
        permissions: ['*'],
      })
    ).plaintext;
    const id = await iss8();
    const took = await call(token, 'PATCH', `/api/issues/${id}`, lease(randomUUID()));
    expect(took.status, textOf(took.body)).toBe(200);
    const moved = await move(id, token, 'in_progress');
    expect(moved.status, textOf(moved.body)).toBe(200);
  });

  it('c5: in_progress → open names the hand-back, the hand-back is accepted and the recovery moves it', async () => {
    const id = await iss8();
    await seedIssueStatus(id, 'in_progress');
    await plantLease(id, GALEWSHOT);
    const back = (recovery?: boolean) =>
      call(world.boxPat, 'POST', `/api/issues/${id}/transition`, {
        toStatus: 'open',
        reason: 'taken under a lease that named no run',
        ...(recovery ? { recovery } : {}),
      });
    const refused = await back();
    expect(codeOf(refused.body)).toBe('ILLEGAL_TRANSITION');
    const said = textOf(refused.body);
    expect(said).toContain('minutes 1');
    expect(said).toContain('recovery: true');
    const handed = await call(world.boxPat, 'PATCH', `/api/issues/${id}`, lease(GALEWSHOT, 1));
    expect(handed.status, textOf(handed.body)).toBe(200);
    const moved = await back(true);
    expect(moved.status, textOf(moved.body)).toBe(200);
    expect(await statusOf(id)).toBe('open');
  });

  it('c5: a recovery refused while a live lease holds names the hand-back', async () => {
    const id = await iss8();
    await declare(id, world.boxPat);
    expect((await move(id, world.boxPat, 'in_progress')).status).toBe(200);
    const refused = await call(world.boxPat, 'POST', `/api/issues/${id}/transition`, {
      toStatus: 'open',
      reason: 'wrongly taken',
      recovery: true,
    });
    expect(codeOf(refused.body)).toBe('ILLEGAL_TRANSITION');
    expect(textOf(refused.body)).toContain('minutes 1');
  });
});
