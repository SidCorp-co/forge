// ISS-2352 on orvio's shape: a one-issue fix after 0.120.4 was cut 0.121.0, not 0.120.5, and the cut by
// the release run declared over it queued a second release job beside that run.
// @direct-test-of packages/core/src/release-batch/start-caller.ts
// @direct-test-of packages/core/src/release-batch/version-store.ts
// @direct-test-of packages/core/src/release-batch/create.ts
// @direct-test-of packages/core/src/release-batch/routes.ts

import { randomUUID } from 'node:crypto';
import { RUN_GROUP_METADATA_KEY } from '@forge/contracts/agent-sessions';
import { JOB_ACT_HEADER } from '@forge/contracts/jobs';
import { RUN_CONTEXT_RUN_HEADER } from '@forge/contracts/run-context';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { releaseEndedRunClaims } from '../../src/issues/index.js';
import { closeRunIfOneShot } from '../../src/pipeline/index.js';
import { stampReleaseShipped } from '../../src/pipeline/run-records.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestDevice,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';
import { declareProductionDocument, releaseWorld } from '../helpers/release-world.js';
import { placedMasterToken } from '../helpers/support-master.js';

let projectId: string;
let ownerId: string;
let token: string;
const fx = releaseWorld(() => ({ projectId, ownerId }));

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
  await fx.seedReleaseRunner();
  const bindingId = await fx.declareProduction({}, 'none');
  await declareProductionDocument({ projectId, ownerId, bindingId, probes: 'none' });
});

const send = (as: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  api(as, 'POST', `/api/projects/${projectId}/release-batches`, body, headers);

async function issueOf(category: string | null): Promise<string> {
  const id = await fx.insertIssue();
  await db.execute(sql`UPDATE issues SET category = ${category} WHERE id = ${id}`);
  return id;
}

const keyOf = async (id: string) =>
  `ISS-${(await rows<{ s: number }>(sql`SELECT iss_seq AS s FROM issues WHERE id = ${id}`))[0]?.s}`;

const releaseJobs = async () =>
  Number(
    (
      await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM jobs WHERE type = 'release_batch'`,
      )
    )[0]?.n ?? -1,
  );

async function shippedAt0_120_4(): Promise<void> {
  const r = await send(token, { issueIds: [await issueOf('feature')] });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const runId = String(r.body.runId);
  await stampReleaseShipped(runId);
  await closeRunIfOneShot(runId, 'completed');
  await releaseEndedRunClaims();
  await db.execute(sql`UPDATE pipeline_runs SET release_version = '0.120.4' WHERE id = ${runId}`);
}

async function declaredRun(box: string, issueIds: string[], role?: string): Promise<string> {
  const runId = randomUUID();
  const metadata = {
    boxRunId: randomUUID(),
    [RUN_GROUP_METADATA_KEY]: await Promise.all(issueIds.map(keyOf)),
    ...(role ? { role } : {}),
  };
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, metadata)
    VALUES (${runId}, ${projectId}, 'system', 'running', now(), ${JSON.stringify(metadata)}::jsonb)`);
  await db.execute(sql`
    INSERT INTO agent_sessions (project_id, device_id, pipeline_run_id, kind, status, started_at, created_at)
    VALUES (${projectId}, ${box}, ${runId}, 'run_session', 'running', now(), now())`);
  return runId;
}

async function masterOnBox(): Promise<{ master: string; box: string }> {
  const agentId = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(projectId, agentId, 'member');
  const box = await createTestDevice(agentId);
  return { master: await placedMasterToken(agentId, projectId, box), box };
}

describe('the version a cut chooses (criterion 1)', () => {
  it('steps a patch for a roster of fixes alone and says why (orvio ISS-377: 0.120.5, never 0.121.0)', async () => {
    await shippedAt0_120_4();
    const fix = await issueOf('bug');
    const r = await send(token, { issueIds: [fix] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.version).toBe('0.120.5');
    expect(r.body.versionChoice).toEqual({
      step: 'patch',
      why: `every issue in the roster is a fix: ${await keyOf(fix)} (bug)`,
    });
    const [cut] = await rows<{ chose: unknown }>(
      sql`SELECT metadata -> 'versionCut' -> 'chose' AS chose FROM pipeline_runs WHERE id = ${String(r.body.runId)}`,
    );
    expect(cut?.chose).toEqual(r.body.versionChoice);
  });

  it('steps a minor where any issue is more than a fix or names no kind, naming it', async () => {
    await shippedAt0_120_4();
    const bare = await issueOf(null);
    const r = await send(token, { issueIds: [await issueOf('bug'), bare] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.version).toBe('0.121.0');
    expect(r.body.versionChoice).toEqual({
      step: 'minor',
      why: `the roster carries more than fixes: ${await keyOf(bare)} (no kind)`,
    });
  });

  it('takes the step the cut names over the roster', async () => {
    await shippedAt0_120_4();
    const minor = await send(token, { issueIds: [await issueOf('bug')], bump: 'minor' });
    expect(minor.status, JSON.stringify(minor.body)).toBe(201);
    expect(minor.body).toMatchObject({
      version: '0.121.0',
      versionChoice: { step: 'minor', why: 'the cut named a minor step' },
    });
  });

  it('refuses a version and a bump together, and any bump but patch or minor, cutting nothing', async () => {
    await shippedAt0_120_4();
    const fix = await issueOf('bug');
    const both = await send(token, { issueIds: [fix], version: '0.120.5', bump: 'patch' });
    expect(both.status).toBe(400);
    expect(JSON.stringify(both.body)).toContain('send `version` or `bump`, not both');
    const major = await send(token, { issueIds: [fix], bump: 'major' });
    expect(major.status).toBe(400);
    expect(await releaseJobs()).toBe(1);
  });
});

describe('a cut called from inside the release working its roster (criterion 2)', () => {
  it('cut by the run declared over the roster, queues no job and names that run as working it', async () => {
    await shippedAt0_120_4();
    const { master, box } = await masterOnBox();
    const fix = await issueOf('bug');
    const run = await declaredRun(box, [fix]);
    const jobsBefore = await releaseJobs();

    const r = await send(master, { issueIds: [fix] }, { [RUN_CONTEXT_RUN_HEADER]: run });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ jobId: null, version: '0.120.5', ownerDeadlineAt: null });
    expect(r.body.workedBy).toMatchObject({ kind: 'run', runId: run });
    expect(await releaseJobs()).toBe(jobsBefore);

    const again = await send(master, { issueIds: [fix] }, { [RUN_CONTEXT_RUN_HEADER]: run });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toMatchObject({ runId: r.body.runId, alreadyWorking: true, jobId: null });
    expect(await releaseJobs()).toBe(jobsBefore);
  });

  it('called by the release job of its own roster, answers with that run and queues no second job', async () => {
    await shippedAt0_120_4();
    const { master } = await masterOnBox();
    const fix = await issueOf('bug');
    const first = await send(master, { issueIds: [fix] });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const jobId = String(first.body.jobId);
    const jobsBefore = await releaseJobs();

    const again = await send(master, { issueIds: [fix] }, { [JOB_ACT_HEADER]: jobId });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body).toMatchObject({
      runId: first.body.runId,
      jobId,
      version: '0.120.5',
      alreadyWorking: true,
      workedBy: { kind: 'job', jobId },
    });
    expect(await releaseJobs()).toBe(jobsBefore);
  });

  it('a run declared over less than the roster, or to judge it, is no release at work: refused as before', async () => {
    await shippedAt0_120_4();
    const { master, box } = await masterOnBox();
    const fix = await issueOf('bug');
    const other = await issueOf('bug');
    const partial = await declaredRun(box, [fix]);
    const judge = await declaredRun(box, [fix, other], 'qa');
    for (const run of [partial, judge]) {
      const r = await send(master, { issueIds: [fix, other] }, { [RUN_CONTEXT_RUN_HEADER]: run });
      expect(r.status, JSON.stringify(r.body)).toBe(403);
    }
    expect(await releaseJobs()).toBe(1);
  });
});
