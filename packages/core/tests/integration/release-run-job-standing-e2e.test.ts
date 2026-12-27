/**
 * FB-1550, FB-1621 (ISS-2279): a release run nothing had deployed yet read "starting" whether its job
 * waited for a slot or was being worked, and its state answered `attempts: []` naming no job
 * (agenfold run cbab4295, 2026-12-27). The page, the release read and the state read now say which.
 *
 * @direct-test-of packages/core/src/release-batch/release-job.ts
 * @direct-test-of packages/core/src/release-batch/state.ts
 */

import { randomUUID } from 'node:crypto';
import { JOB_MACHINE } from '@forge/contracts/job-machine';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { jobs } from '../../src/db/schema.js';
import { transition } from '../../src/lifecycle/transition.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { releaseWorld } from '../helpers/release-world.js';

let projectId = '';
let ownerId = '';
let token = '';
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
  token = await userToken(ownerId);
  await fx.declareProduction({ baseUrl: 'http://coolify.invalid', targets: [] }, 'none');
  await fx.seedReleaseRunner();
});

const get = async (path: string) => {
  const res = await api(token, 'GET', `/api/projects/${projectId}${path}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as Record<string, never>;
};

async function stands(runId: string, version: string) {
  const state = (await get(`/release-batches/${runId}/state`)) as unknown as {
    releaseJob: { state: string; says: string; since?: string; sessionId?: string | null };
    attempts: unknown[];
    attemptsList: string;
  };
  const { release } = (await get(`/releases/${version}`)) as unknown as {
    release: { waitingOn: { act: string; rule: string } };
  };
  return { state, waitingOn: release.waitingOn };
}

describe('a running release says where its release job stands (FB-1550, FB-1621)', () => {
  it('queued, then worked by a session, then with no job at all: three different answers', async () => {
    const { runId, version } = await fx.claim([await fx.insertIssue('awaiting_release')]);

    const queued = await stands(runId, String(version));
    expect(queued.state.releaseJob).toMatchObject({ state: 'queued' });
    expect(queued.state.attempts).toEqual([]);
    expect(queued.state.attemptsList).toContain('deploy and verify acts only');
    expect(queued.waitingOn.act).toContain('waiting for a free slot since');
    expect(queued.waitingOn.act).toBe(queued.state.releaseJob.says);
    // ISS-2238: the page says the cut dispatched the job, so no master sends its own run
    expect(queued.waitingOn.rule).toContain('send no release run of your own');

    const session = randomUUID();
    await transition(db, JOB_MACHINE, {
      to: 'dispatched',
      set: { dispatchedAt: new Date(), agentSessionId: session },
      where: eq(jobs.pipelineRunId, runId),
      reason: null,
      actor: { type: 'system' },
      source: 'release-run-job-standing-e2e',
    });
    const worked = await stands(runId, String(version));
    expect(worked.state.releaseJob).toMatchObject({ state: 'working', sessionId: session });
    expect(worked.waitingOn.act).toContain(`working in session ${session.slice(0, 8)} since`);
    expect(worked.waitingOn.act).toBe(worked.state.releaseJob.says);

    await db.execute(sql`DELETE FROM jobs WHERE pipeline_run_id = ${runId}`);
    const none = await stands(runId, String(version));
    expect(none.state.releaseJob).toEqual({ state: 'none', says: 'no release job queued' });
    expect(none.waitingOn.act).toBe('no release job queued');
  });
});
