/**
 * ISS-1651: a prepare nobody received leaves nothing taken behind it, and a box that cannot prepare a
 * job says so by name.
 *
 * - A job given back unstarted gives back its token with its hold, and its next prepare reuses the
 *   session it holds: two prepares, one session and one live token.
 * - A prepare refused past its bound gives back its hold and revokes the token it minted, and the
 *   next prepare leaves one session and one live token.
 * - A box whose prepares of a queued job failed fails it through the runner's `/fail` door, naming
 *   the master session that asked; a queued job failed without one, or under a session that is not
 *   the box's master, is refused by name.
 *
 * @direct-test-of packages/core/src/devices/claim.ts
 * @direct-test-of packages/core/src/jobs/master-holds.ts
 * @direct-test-of packages/core/src/jobs/agent-session-link.ts
 * @direct-test-of packages/core/src/jobs/lifecycle-routes.ts
 * @direct-test-of packages/core/src/jobs/job-queries.ts
 * @direct-test-of packages/core/src/steward/job.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.POOL_PREPARE_BOUND_MS = '3000';
});

import { db } from '../../src/db/client.js';
import { api } from '../helpers/api.js';
import {
  closeWorld,
  type Doc,
  settleOutbox,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';

let projectId = '';
let ownerId = '';
let boxPat = '';
let sessionId = '';
let seq = 0;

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
      name: 'box-prepare-abandon',
      deviceId: box,
      projectIds: [projectId],
    })
  ).plaintext;
  const master = await call(boxPat, 'POST', '/api/devices/me/master-session', {
    projectId,
    name: 'prepare-abandon-master',
    maxJobPanes: 1,
  });
  expect(master.status, JSON.stringify(master.body)).toBeLessThan(300);
  sessionId = master.body.sessionId as string;
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

async function call(token: string, method: 'GET' | 'POST', path: string, body?: unknown) {
  const res = await api(token, method, path, body);
  return { status: res.status, body: res.body as Doc };
}

/** A queued steward job for a running release follow-through run, as the steward dispatch makes it. */
async function stewardJob(): Promise<string> {
  seq += 1;
  const issue = await createTestIssue(projectId, ownerId, seq, {
    status: 'closed',
    createdAt: new Date(),
    mergedAt: new Date(),
  });
  const [made] = await rows<{ id: string }>(sql`
    INSERT INTO steward_runs (project_id, subject_kind, subject_id, subject_key, trigger, events, acts_to_run,
                              state, not_before, started_at)
    VALUES (${projectId}, 'issue', ${issue.id}, ${issue.key}, 'release.shipped', '[]'::jsonb,
            ARRAY['release_followthrough']::text[], 'running', now(), now())
    RETURNING id`);
  const runId = made?.id ?? '';
  const { enqueueStewardJob } = await import('../../src/steward/job.js');
  const { stewardRuns } = await import('../../src/db/schema-steward-runs.js');
  const { eq } = await import('drizzle-orm');
  const [run] = await db.select().from(stewardRuns).where(eq(stewardRuns.id, runId));
  if (!run) throw new Error('the steward run row was not written');
  const started = await enqueueStewardJob(run, ['release_followthrough']);
  if (!started.ok) throw new Error(started.failure);
  await rows(sql`UPDATE steward_runs SET job_id = ${started.jobId} WHERE id = ${runId}`);
  return started.jobId;
}

const prepare = (jobId: string) =>
  call(boxPat, 'POST', '/api/devices/me/pool/prepare', { jobId, sessionId });

const codeOf = (body: Doc) => (body.error as { code?: string } | undefined)?.code ?? body.code;

/** The steward token a prepared brief carries; never printed. */
function briefToken(prepared: Doc): string {
  const brief = (prepared.prepared as { promptString?: string } | undefined)?.promptString ?? '';
  const token = /Authorization: Bearer (\S+?)"/.exec(brief)?.[1];
  if (!token) throw new Error('the prepared brief carries no steward token');
  return token;
}

const preparedSession = (prepared: Doc) =>
  (prepared.prepared as { agentSessionId?: string } | undefined)?.agentSessionId;

/** The job's live steward tokens. */
const liveTokens = async (jobId: string) =>
  (
    await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM personal_access_tokens
       WHERE (name = ${`steward job ${jobId}`} OR name LIKE ${`steward job ${jobId} #%`})
         AND revoked_at IS NULL`)
  )[0]?.n;

/** Every session ever minted for the job, live or ended. */
const sessionsOf = async (jobId: string) =>
  (
    await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM agent_sessions WHERE metadata->>'jobId' = ${jobId}`)
  )[0]?.n;

const jobRow = async (jobId: string) =>
  (
    await rows<{ status: string; held_by: string | null; error: string | null }>(sql`
      SELECT status, held_by, error FROM jobs WHERE id = ${jobId}`)
  )[0];

const works = async (token: string) =>
  (await call(token, 'GET', `/api/projects/${projectId}`)).status === 200;

const giveBack = (jobId: string) =>
  call(boxPat, 'POST', '/api/devices/me/pool/release', { jobId, sessionId });

describe('a repeat prepare reuses what the job holds (ISS-1651)', () => {
  it('prepares a job given back unstarted on its session, with one live token', async () => {
    const jobId = await stewardJob();
    const first = await prepare(jobId);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const firstToken = briefToken(first.body);

    // the box could not start it: its hold goes back, and with it the token no pane works on
    const back = await giveBack(jobId);
    expect([back.status, back.body.released], JSON.stringify(back.body)).toEqual([200, 1]);
    expect(await jobRow(jobId)).toMatchObject({ status: 'queued', held_by: null });
    expect(await liveTokens(jobId)).toBe(0);
    expect(await works(firstToken)).toBe(false);

    const second = await prepare(jobId);
    expect([second.status, codeOf(second.body) ?? null], JSON.stringify(second.body)).toEqual([
      200,
      null,
    ]);
    expect(preparedSession(second.body)).toBe(preparedSession(first.body));
    expect(await sessionsOf(jobId)).toBe(1);
    expect(await liveTokens(jobId)).toBe(1);
    expect(await works(briefToken(second.body))).toBe(true);

    const started = await call(boxPat, 'POST', '/api/devices/me/pool/start', { jobId, sessionId });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
  });
});

describe('a prepare refused past its bound (ISS-1651)', () => {
  it('gives back its hold and the token it minted, and the next prepare holds one of each', async () => {
    const jobId = await stewardJob();
    const { lockPatName } = await import('../../src/credentials/pat.js');
    let unlock: () => void = () => {};
    const locked = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    let lockTaken: () => void = () => {};
    const taken = new Promise<void>((resolve) => {
      lockTaken = resolve;
    });
    // another mint of the job's token holds its name, so the prepare's mint waits past the bound
    const holder = db
      .transaction(async (tx) => {
        await lockPatName(tx, `steward job ${jobId}`);
        lockTaken();
        await locked;
        tx.rollback();
      })
      .catch(() => {});
    await taken;

    const refused = await prepare(jobId);
    expect([refused.status, codeOf(refused.body)], JSON.stringify(refused.body)).toEqual([
      409,
      'POOL_PREPARE_OVER_BOUND',
    ]);
    unlock();
    await holder;
    // the late mint lands once the name is free, and the next step gives back everything it took
    await new Promise((r) => setTimeout(r, 1_500));
    expect(await jobRow(jobId)).toMatchObject({ status: 'queued', held_by: null });
    expect(await liveTokens(jobId)).toBe(0);

    const again = await prepare(jobId);
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await liveTokens(jobId)).toBe(1);
    expect(await sessionsOf(jobId)).toBe(1);
    expect(await works(briefToken(again.body))).toBe(true);
    await giveBack(jobId);
  }, 30_000);
});

describe('a job its box could not prepare is failed by name (ISS-1651)', () => {
  const failure = 'pool prepare failed 3 times: timed out after 15s';

  it('fails a queued job through /fail naming the master session, giving back what it held', async () => {
    const jobId = await stewardJob();
    const first = await prepare(jobId);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const token = briefToken(first.body);

    const failed = await call(boxPat, 'POST', `/api/jobs/${jobId}/fail`, {
      error: failure,
      prepare: { sessionId },
    });
    expect([failed.status, failed.body.status], JSON.stringify(failed.body)).toEqual([
      200,
      'failed',
    ]);
    await settleOutbox();
    const job = await jobRow(jobId);
    expect(job).toMatchObject({ status: 'failed', held_by: null });
    expect(job?.error).toContain(failure);
    expect(await liveTokens(jobId)).toBe(0);
    expect(await works(token)).toBe(false);
  });

  it('refuses a queued job failed without the master session that asked', async () => {
    const jobId = await stewardJob();
    const refused = await call(boxPat, 'POST', `/api/jobs/${jobId}/fail`, { error: failure });
    expect([refused.status, codeOf(refused.body)], JSON.stringify(refused.body)).toEqual([
      422,
      'INVALID_STATE',
    ]);
    expect(JSON.stringify(refused.body)).toContain('prepare.sessionId');
    expect((await jobRow(jobId))?.status).toBe('queued');
  });

  it('refuses a queued job failed under a session that is not this box’s master', async () => {
    const jobId = await stewardJob();
    const refused = await call(boxPat, 'POST', `/api/jobs/${jobId}/fail`, {
      error: failure,
      prepare: { sessionId: '00000000-0000-4000-8000-000000000000' },
    });
    expect(codeOf(refused.body), JSON.stringify(refused.body)).toBe('MASTER_SESSION_NOT_HELD');
    expect((await jobRow(jobId))?.status).toBe('queued');
  });
});
