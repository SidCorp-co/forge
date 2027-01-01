/**
 * ISS-2420 (REQ-173, FB-1916): steward job a099c567, ISS-2417's follow-through, stopped on a changed
 * login and was only cancelled. Replayed: c1 the master's retry queues its twin naming it, c2 the box
 * starts it fresh, c3 refusals write nothing, c4 every end reads the retry.
 *
 * @direct-test-of packages/core/src/jobs/retry-asked.ts
 * @direct-test-of packages/core/src/jobs/retry-links.ts
 * @direct-test-of packages/core/src/jobs/resume-policy.ts
 * @direct-test-of packages/core/src/jobs/lifecycle-routes.ts
 * @direct-test-of packages/core/src/jobs/cards.ts
 * @direct-test-of packages/core/src/steward/job-retry.ts
 * @direct-test-of packages/core/src/steward/read.ts
 * @direct-test-of packages/core/src/pipeline/enqueue-helper.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { supportMaster } from '../helpers/support-master.js';

let projectId = '';
let ownerId = '';
let boxId = '';
let boxPat = '';
let boxSession = '';
let ownerJwt = '';
let master = { userId: '', token: '' };
let memberJwt = '';
let agentOwnPat = '';
let seq = 2416;

const REASON = 'Its pane stopped on the usage limit when the box login changed.';

async function call(token: string, method: 'GET' | 'POST', path: string, body?: unknown) {
  const res = await api(token, method, path, body);
  return { status: res.status, body: res.body as Doc };
}

const codeOf = (body: Doc) =>
  ((body.error as { refusals?: { code: string }[] } | undefined)?.refusals ?? []).map(
    (r) => r.code,
  );

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const { mintPat } = await import('../../src/credentials/pat.js');
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  ownerJwt = await signUserToken(ownerId);
  boxId = await createTestDevice(ownerId);
  await bindTestRunner(projectId, boxId);
  boxPat = (
    await mintPat({
      permissions: ['*'],
      userId: ownerId,
      name: 'box-retry',
      deviceId: boxId,
      projectIds: [projectId],
    })
  ).plaintext;
  const session = await call(boxPat, 'POST', '/api/devices/me/master-session', {
    projectId,
    name: 'job-retry-master',
    maxJobPanes: 2,
  });
  expect(session.status, JSON.stringify(session.body)).toBeLessThan(300);
  boxSession = session.body.sessionId as string;
  master = await supportMaster(projectId);
  const memberId = (await createTestUser({ verified: true })).id;
  await addProjectMember(projectId, memberId, 'member');
  memberJwt = await signUserToken(memberId);
  agentOwnPat = (
    await mintPat({
      permissions: ['*'],
      userId: master.userId,
      name: 'an agent account token',
      projectIds: [projectId],
    })
  ).plaintext;
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const prepare = (jobId: string) =>
  call(boxPat, 'POST', '/api/devices/me/pool/prepare', { jobId, sessionId: boxSession });
const start = (jobId: string) =>
  call(boxPat, 'POST', '/api/devices/me/pool/start', { jobId, sessionId: boxSession });

function briefToken(prepared: Doc): string {
  const brief = (prepared.prepared as { promptString?: string } | undefined)?.promptString ?? '';
  const token = /Authorization: Bearer (\S+?)"/.exec(brief)?.[1];
  if (!token) throw new Error('the prepared brief carries no steward token');
  return token;
}

async function stoppedFollowThrough(): Promise<{
  runId: string;
  jobId: string;
  issue: { id: string; key: string };
}> {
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
  const jobId = started.jobId;
  const prepared = await prepare(jobId);
  expect(prepared.status, JSON.stringify(prepared.body)).toBe(200);
  const started2 = await start(jobId);
  expect(started2.status, JSON.stringify(started2.body)).toBe(200);
  // a session a plain retry would continue: the case that asked to copy it across accounts
  await rows(sql`
    UPDATE agent_sessions SET claude_session_id = ${`claude-${randomUUID()}`}
     WHERE id = (SELECT agent_session_id FROM jobs WHERE id = ${jobId}) RETURNING id`);
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  await withKernelMarker(db, (tx) =>
    tx.execute(sql`UPDATE jobs SET failure_action = 'retry' WHERE id = ${jobId}`),
  );
  const cancelled = await call(ownerJwt, 'POST', `/api/jobs/${jobId}/cancel`, {
    reason: 'the pane stopped on the usage limit',
  });
  expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
  const acked = await call(boxPat, 'POST', `/api/jobs/${jobId}/kill-ack`, { outcome: 'killed' });
  expect(acked.body).toMatchObject({ settled: true });
  return { runId, jobId, issue };
}

const retry = (token: string, jobId: string, reason = REASON) =>
  call(token, 'POST', `/api/jobs/${jobId}/retry`, { reason });

async function writes(): Promise<{ jobs: number; events: number; runs: number }> {
  const [n] = await rows<{ jobs: number; events: number; runs: number }>(sql`
    SELECT (SELECT count(*)::int FROM jobs WHERE project_id = ${projectId}) AS jobs,
           (SELECT count(*)::int FROM job_events e JOIN jobs j ON j.id = e.job_id
             WHERE j.project_id = ${projectId}) AS events,
           (SELECT count(*)::int FROM steward_runs WHERE project_id = ${projectId}) AS runs`);
  if (!n) throw new Error('no count');
  return n;
}

describe('a stopped steward follow-through, retried by the master (ISS-2420)', () => {
  let stopped = { runId: '', jobId: '', issue: { id: '', key: '' } };
  let retried = '';

  beforeAll(async () => {
    stopped = await stoppedFollowThrough();
  });

  it('c1: queues a new job of the same kind and acts for the same item, naming the stopped job, the reason and who asked on both', async () => {
    const res = await retry(master.token, stopped.jobId);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ retries: stopped.jobId, status: 'queued' });
    retried = res.body.jobId as string;
    expect(retried).not.toBe(stopped.jobId);

    const [row] = await rows<{
      type: string;
      status: string;
      retry_of: string | null;
      acts: string[];
      subject_id: string;
      subject_kind: string;
      run_state: string;
    }>(sql`
      SELECT j.type, j.status, j.retry_of, r.subject_id, r.subject_kind, r.state AS run_state,
             ARRAY(SELECT jsonb_array_elements_text(j.payload -> 'stewardActs')) AS acts
        FROM jobs j JOIN steward_runs r ON r.job_id = j.id WHERE j.id = ${retried}`);
    expect(row).toMatchObject({
      type: 'steward',
      status: 'queued',
      retry_of: stopped.jobId,
      acts: ['release_followthrough'],
      subject_kind: 'issue',
      subject_id: stopped.issue.id,
      run_state: 'running',
    });
    const [old] = await rows<{ state: string }>(
      sql`SELECT state FROM steward_runs WHERE id = ${stopped.runId}`,
    );
    expect(old?.state).toBe('failed');

    const said = await rows<{ job_id: string; data: Doc }>(sql`
      SELECT job_id, data FROM job_events
       WHERE job_id IN (${stopped.jobId}, ${retried}) AND kind = 'intervention'
         AND data ->> 'action' = 'retry' ORDER BY job_id = ${retried}`);
    expect(said.map((e) => [e.job_id, e.data.reason, e.data.actor])).toEqual([
      [stopped.jobId, REASON, master.userId],
      [retried, REASON, master.userId],
    ]);
    expect(said[0]?.data.retriedBy).toBe(retried);
    expect(said[1]?.data.retries).toBe(stopped.jobId);
  });

  it('c2: is taken and started fresh on the box, never offered the stopped session, and settles its own run', async () => {
    const [carried] = await rows<{ session: string | null; device: string | null }>(sql`
      SELECT agent_session_id AS session, device_id AS device FROM jobs WHERE id = ${retried}`);
    expect(carried).toEqual({ session: null, device: null });

    const prepared = await prepare(retried);
    expect(prepared.status, JSON.stringify(prepared.body)).toBe(200);
    const job = prepared.body.prepared as {
      priorClaudeSessionId: string | null;
      payload: Record<string, unknown>;
      agentSessionId: string;
    };
    expect(job.priorClaudeSessionId).toBeNull();
    expect(job.payload.claudeSessionId).toBeUndefined();
    const [resume] = await rows<{ drop: string | null; resumed: boolean | null }>(sql`
      SELECT metadata -> 'resume' ->> 'dropReason' AS drop,
             (metadata -> 'resume' ->> 'resumed')::boolean AS resumed
        FROM agent_sessions WHERE id = ${job.agentSessionId}`);
    expect(resume).toEqual({ drop: 'retry_asked', resumed: false });

    expect((await start(retried)).status).toBe(200);
    const [run] = await rows<{ id: string }>(
      sql`SELECT id FROM steward_runs WHERE job_id = ${retried}`,
    );
    const done = await call(
      briefToken(prepared.body),
      'POST',
      `/api/projects/${projectId}/steward-runs/${run?.id}/done`,
      { refused: [] },
    );
    expect([done.status, done.body], JSON.stringify(done.body)).toEqual([200, { state: 'done' }]);
  });

  it('c3: refuses a finished job, naming it, with nothing written', async () => {
    const before = await writes();
    const res = await retry(master.token, retried);
    expect([res.status, codeOf(res.body)], JSON.stringify(res.body)).toEqual([
      422,
      ['JOB_RETRY_FINISHED'],
    ]);
    expect(await writes()).toEqual(before);
  });

  it('c4: the stopped job, its retry, the reason and who asked read on each job and on the item’s steward runs', async () => {
    const oldJob = await call(master.token, 'GET', `/api/jobs/${stopped.jobId}`);
    expect(oldJob.body.retry).toMatchObject({
      retries: null,
      retriedBy: { jobId: retried, reason: REASON, askedBy: master.userId },
    });
    const newJob = await call(master.token, 'GET', `/api/jobs/${retried}`);
    expect(newJob.body).toMatchObject({
      retryOf: stopped.jobId,
      retry: {
        retries: { jobId: stopped.jobId, reason: REASON, askedBy: master.userId },
        retriedBy: null,
      },
    });
    const runs = await call(
      master.token,
      'GET',
      `/api/projects/${projectId}/steward-runs?subject=${stopped.issue.key}`,
    );
    const byJob = new Map(
      (runs.body.runs as { jobId: string; jobRetry: Doc | null }[]).map((r) => [r.jobId, r]),
    );
    expect(byJob.get(retried)?.jobRetry).toMatchObject({
      retries: { jobId: stopped.jobId, reason: REASON },
    });
    expect(byJob.get(stopped.jobId)?.jobRetry).toMatchObject({
      retriedBy: { jobId: retried, reason: REASON },
    });
  });
});

describe('a retry refused by name, nothing written (ISS-2420 c3)', () => {
  it('refuses a second retry while the first is live, naming it', async () => {
    const stopped = await stoppedFollowThrough();
    const first = await retry(master.token, stopped.jobId);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const before = await writes();
    const again = await retry(master.token, stopped.jobId);
    expect([again.status, codeOf(again.body)], JSON.stringify(again.body)).toEqual([
      422,
      ['JOB_RETRY_EXISTS'],
    ]);
    expect(JSON.stringify(again.body)).toContain(first.body.jobId as string);
    expect(await writes()).toEqual(before);
  });

  it('refuses a caller who is neither the project’s master nor a project admin', async () => {
    const stopped = await stoppedFollowThrough();
    const before = await writes();
    for (const token of [memberJwt, agentOwnPat]) {
      const res = await retry(token, stopped.jobId);
      expect([res.status, codeOf(res.body)], JSON.stringify(res.body)).toEqual([
        403,
        ['JOB_RETRY_FORBIDDEN'],
      ]);
    }
    expect(await writes()).toEqual(before);
  });

  it('refuses a job not yet stopped, naming the cancel door', async () => {
    seq += 1;
    const issue = await createTestIssue(projectId, ownerId, seq, {
      status: 'open',
      createdAt: new Date(),
    });
    const queued = await call(ownerJwt, 'POST', `/api/projects/${projectId}/jobs`, {
      type: 'custom',
      issueId: issue.id,
      payload: { promptString: 'do the thing' },
    });
    expect(queued.status, JSON.stringify(queued.body)).toBe(201);
    const before = await writes();
    const res = await retry(ownerJwt, queued.body.id as string);
    expect([res.status, codeOf(res.body)], JSON.stringify(res.body)).toEqual([
      422,
      ['JOB_RETRY_STILL_LIVE'],
    ]);
    expect(JSON.stringify(res.body)).toContain('/cancel');
    expect(await writes()).toEqual(before);
  });
});

describe('an issue job retried by a project admin (ISS-2420 c1, c4)', () => {
  it('queues the same payload for the same issue, and the issue’s job list reads both ends', async () => {
    seq += 1;
    const issue = await createTestIssue(projectId, ownerId, seq, {
      status: 'open',
      createdAt: new Date(),
    });
    const queued = await call(ownerJwt, 'POST', `/api/projects/${projectId}/jobs`, {
      type: 'custom',
      issueId: issue.id,
      payload: { promptString: 'build it', skillName: 'custom-build', note: 'kept' },
      modelTier: 'sonnet',
    });
    const stoppedId = queued.body.id as string;
    expect((await call(ownerJwt, 'POST', `/api/jobs/${stoppedId}/cancel`, {})).status).toBe(200);

    const res = await retry(ownerJwt, stoppedId, 'the login changed under it');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const [row] = await rows<{ issue_id: string; payload: Doc; model_tier: string; type: string }>(
      sql`SELECT issue_id, payload, model_tier, type FROM jobs WHERE id = ${res.body.jobId as string}`,
    );
    expect(row).toMatchObject({
      issue_id: issue.id,
      type: 'custom',
      model_tier: 'sonnet',
      payload: { promptString: 'build it', skillName: 'custom-build', note: 'kept' },
    });

    const list = await call(ownerJwt, 'GET', `/api/projects/${projectId}/jobs?issueId=${issue.id}`);
    const items = list.body.items as { id: string; retry: Doc | null }[];
    const byId = new Map(items.map((i) => [i.id, i.retry]));
    expect(byId.get(stoppedId)).toMatchObject({
      retriedBy: { jobId: res.body.jobId, reason: 'the login changed under it', askedBy: ownerId },
    });
    expect(byId.get(res.body.jobId as string)).toMatchObject({
      retries: { jobId: stoppedId, reason: 'the login changed under it', askedBy: ownerId },
    });
  });

  it('the cancel card says a cancel queues no replacement and names the retry door', async () => {
    const { JOB_REST_CARDS } = await import('../../src/jobs/cards.js');
    const practice = JOB_REST_CARDS['POST /api/jobs/:id/cancel'].practice.join(' ');
    expect(practice).toMatch(/queues no replacement/);
    expect(practice).toContain('POST /api/jobs/:id/retry');
    expect(JOB_REST_CARDS['POST /api/jobs/:id/retry']).toBeDefined();
  });
});
