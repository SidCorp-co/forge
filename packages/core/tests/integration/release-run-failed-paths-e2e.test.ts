/**
 * ISS-928 (d): every path that still ends a release run `failed` writes its code and its reason. One
 * test per writer, each driving the writer itself against real Postgres and reading the failure back
 * the way the release page and the repair read it (`pipeline/run-failure.ts:readRunFailure`), and as
 * the run summary shows it (`GET /api/pipeline-runs/:id`, which read no failure at all): the finish
 * that closed none of its roster under a failed deploy, the record that closed none, a deploy that failed under a close,
 * a cut that lost its claim, and the kernel's close of an unshipped release asked to end otherwise.
 * That no writer can drop the cause is the compiler's (`pipeline/run-end.test.ts`).
 *
 * @direct-test-of packages/core/src/release-batch/finish.ts
 * @direct-test-of packages/core/src/release-batch/recorded.ts
 * @direct-test-of packages/core/src/release-batch/claim-conflicts.ts
 * @direct-test-of packages/core/src/pipeline/runs.ts
 * @direct-test-of packages/core/src/pipeline/runs-cascade.ts
 * @direct-test-of packages/core/src/pipeline/run-failure.ts
 * @direct-test-of packages/core/src/pipeline/runs-rollup.ts
 * @direct-test-of packages/core/src/release-batch/system-ended-runs.ts
 * @direct-test-of packages/core/src/masters/owed-release-runs-ended.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import type { TransitionActor } from '../../src/issues/index.js';
import { releaseRunsEndedLine } from '../../src/masters/owed-release-runs-ended.js';
import { closeRun, closeRunIfOneShot, readRunFailure } from '../../src/pipeline/index.js';
import { loadPipelineRunSummary } from '../../src/pipeline/runs-rollup.js';
import { askQuestion } from '../../src/questions/index.js';
import { claimRoster } from '../../src/release-batch/claim-conflicts.js';
import { finishReleaseBatch } from '../../src/release-batch/finish.js';
import { endRecordRun } from '../../src/release-batch/recorded.js';
import { releaseRunsEndedSince } from '../../src/release-batch/system-ended-runs.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';
import { releaseWorld } from '../helpers/release-world.js';

let projectId: string;
let ownerId: string;
const fx = releaseWorld(() => ({ projectId, ownerId }));

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  await fx.declareProduction({ baseUrl: 'http://coolify.invalid', targets: [] });
  await fx.seedReleaseRunner();
});

const actor = (): TransitionActor => ({ type: 'user', id: ownerId, agency: 'human' });

/** The run as it ended, and the failure it carries as every reader reads it. */
async function ended(runId: string) {
  const [run] = await rows<{ status: string; released: unknown; metadata: unknown }>(sql`
    SELECT status, release_released_at AS released, metadata FROM pipeline_runs WHERE id = ${runId}`);
  const failure = readRunFailure(run?.metadata);
  // the run summary is the other door a failed release run is read through: it shows the same
  // failure, never a run that reads `failed` with no code (adminhub-api 46a3abe4)
  const summary = await loadPipelineRunSummary(runId);
  expect(summary?.status).toBe(run?.status);
  expect(summary?.failure ?? null).toEqual(failure);
  return { status: run?.status, released: run?.released ?? null, failure };
}

/** A release run open at its release step, wearing `version`, holding nothing. */
async function openRelease(version: string, source = 'release-batch'): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, release_version, metadata)
    VALUES (${id}, ${projectId}, 'system', 'running', now(), ${version},
            ${JSON.stringify({ source, issueIds: [] })}::jsonb)`);
  return id;
}

async function askedAtTheGate(): Promise<string> {
  const id = await fx.insertIssue('awaiting_release');
  await askQuestion({
    id: randomUUID(),
    projectId,
    issueId: id,
    prompt: 'Is Half half of the large width?',
    blockerKind: 'human',
    answer: { shape: 'free_text', needed: 'the width rule', recommended: 'Half of the page.' },
  });
  return id;
}

describe('every failed end of a release run names its code and reason', () => {
  it('a finish that closed none of its roster while its deploy failed: deploy_failed, naming the deploy', async () => {
    const asked = await askedAtTheGate();
    const { runId } = await fx.claim([asked]);
    await db.execute(sql`
      UPDATE pipeline_runs SET metadata = metadata || ${JSON.stringify({
        __forge_deploy_confirm: {
          'target:prod': {
            bindingId: randomUUID(),
            deploymentUuid: 'dep-2',
            targetLabel: 'production',
            status: 'failed',
            deadlineAt: new Date(Date.now() + 60_000).toISOString(),
            detail: 'the build exited 1',
          },
        },
      })}::jsonb WHERE id = ${runId}`);
    await finishReleaseBatch(runId, actor());
    const run = await ended(runId);
    expect(run).toMatchObject({ status: 'failed', released: null });
    expect(run.failure).toMatchObject({ code: 'deploy_failed' });
    expect(run.failure?.detail).toContain('the build exited 1');
  });

  it('a record that closed none and stands on nothing else: release_record_incomplete', async () => {
    const runId = await openRelease('0.7.0', 'release-record');
    const stuck = randomUUID();
    await endRecordRun(runId, '0.7.0', {
      closed: [],
      failed: [{ id: stuck, reason: 'an open question refuses the close' }],
    });
    const run = await ended(runId);
    expect(run).toMatchObject({ status: 'failed', released: null });
    expect(run.failure).toMatchObject({ code: 'release_record_incomplete' });
    expect(run.failure?.detail).toContain(stuck);
  });

  it('a close asked `completed` while a deploy it dispatched failed: deploy_failed', async () => {
    const runId = await openRelease('0.7.1');
    await db.execute(sql`
      UPDATE pipeline_runs SET metadata = metadata || ${JSON.stringify({
        __forge_deploy_confirm: {
          'target:prod': {
            bindingId: randomUUID(),
            deploymentUuid: 'dep-1',
            targetLabel: 'production',
            status: 'failed',
            deadlineAt: new Date(Date.now() + 60_000).toISOString(),
            detail: 'the build exited 1',
          },
        },
      })}::jsonb WHERE id = ${runId}`);
    expect(await closeRun(runId, 'completed')).toBe('settled');
    const run = await ended(runId);
    expect(run.status).toBe('failed');
    expect(run.failure).toMatchObject({ code: 'deploy_failed' });
    expect(run.failure?.detail).toContain('the build exited 1');
  });

  it('a cut that lost a claim to another release: CLAIM_CONFLICT, naming who holds it', async () => {
    const issue = await fx.insertIssue('awaiting_release');
    const holder = await fx.claim([issue]);
    const runId = await openRelease('0.7.2');
    await expect(claimRoster(projectId, [issue], runId, ownerId)).rejects.toThrow(/CLAIM_CONFLICT/);
    const run = await ended(runId);
    expect(run.status).toBe('failed');
    expect(run.failure).toMatchObject({ code: 'CLAIM_CONFLICT' });
    expect(run.failure?.detail.length).toBeGreaterThan(0);
    expect(holder.runId).not.toBe(runId);
  });

  it('an unshipped release asked to close `completed`: release_not_shipped', async () => {
    const runId = await openRelease('0.7.3');
    await closeRunIfOneShot(runId, 'completed');
    const run = await ended(runId);
    expect(run).toMatchObject({ status: 'failed', released: null });
    expect(run.failure).toMatchObject({ code: 'release_not_shipped' });
    expect(run.failure?.detail).toContain('0.7.3');
  });

  it('an unshipped release cancelled with no abort: release_cancelled_without_abort', async () => {
    const runId = await openRelease('0.7.4');
    await closeRunIfOneShot(runId, 'cancelled');
    const run = await ended(runId);
    expect(run).toMatchObject({ status: 'failed', released: null });
    expect(run.failure).toMatchObject({ code: 'release_cancelled_without_abort' });
    expect(run.failure?.detail).toContain('0.7.4');
  });
});

describe("the project's master is told a release run the system ended, once (ISS-2249 c2)", () => {
  it('a system cancel mid-deploy names the run, the cancel and its last step, in the first pass after it only', async () => {
    const before = new Date(Date.now() - 1000);
    const runId = await openRelease('0.7.5');
    await db.execute(sql`UPDATE pipeline_runs SET current_step = 'deploy' WHERE id = ${runId}`);
    await closeRunIfOneShot(runId, 'cancelled');
    const told = await releaseRunsEndedSince(projectId, before);
    expect(told).toEqual([
      expect.objectContaining({
        runId,
        version: '0.7.5',
        code: 'release_cancelled_without_abort',
        step: 'deploy',
      }),
    ]);
    const line = releaseRunsEndedLine(told);
    for (const said of [runId, '0.7.5', 'release_cancelled_without_abort', 'at step deploy']) {
      expect(line).toContain(said);
    }
    // a pass that began after the end has been handed it: the next one is not
    expect(await releaseRunsEndedSince(projectId, new Date(Date.now() + 1000))).toEqual([]);
  });

  it("a person's abort is not told back to the master, nor a shipped release", async () => {
    const before = new Date(Date.now() - 1000);
    const aborted = await openRelease('0.7.6');
    await db.execute(sql`
      UPDATE pipeline_runs SET metadata = metadata || '{"abort":{"by":"u","reason":"stop"}}'::jsonb
       WHERE id = ${aborted}`);
    await closeRunIfOneShot(aborted, 'cancelled');
    const shipped = await openRelease('0.7.7');
    await db.execute(
      sql`UPDATE pipeline_runs SET release_released_at = now() WHERE id = ${shipped}`,
    );
    await closeRunIfOneShot(shipped, 'completed');
    expect(await releaseRunsEndedSince(projectId, before)).toEqual([]);
  });
});
