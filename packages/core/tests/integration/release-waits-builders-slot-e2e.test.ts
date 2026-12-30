/**
 * ISS-2244 (FB-1361, sid-sso 2026-12-24; FB-1427, sid-growth 12-25): an approved release run waited
 * queued while builders held every job pane on its box, and each freed pane went to the next builder.
 * Planted: a box whose `max_job_panes` builders fill, a release job queued for another project, and a
 * builder queued behind it. The builder's prepare is refused RELEASE_WAITS_ON_THIS_BOX naming the
 * release job, before and after a pane frees, so the release takes the next one; the release's own
 * prepare is let through, and its page and its run's standing name the box, its ceiling and its place.
 *
 * @direct-test-of packages/core/src/devices/release-waits.ts
 * @direct-test-of packages/core/src/release-batch/release-job-wait.ts
 * @direct-test-of packages/core/src/release-batch/release-job.ts
 * @direct-test-of packages/core/src/runs/standing-live.ts
 */

import { randomUUID } from 'node:crypto';
import { sayEn } from '@forge/contracts/said';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { refuseWhileReleaseWaits } from '../../src/devices/release-waits.js';
import { releaseJobAct, releaseJobsOf } from '../../src/release-batch/release-job.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

const BOX = 'sid-xeon-1';
const world = {
  ownerId: '',
  box: '',
  pat: '',
  release: { projectId: '', runId: '', jobId: '' },
  builders: { projectId: '', runId: '', sessionId: '', held: [] as string[] },
};

async function master(projectId: string): Promise<string> {
  const res = await api(world.pat, 'POST', '/api/devices/me/master-session', {
    projectId,
    name: `master-${projectId.slice(0, 8)}`,
    maxJobPanes: 2,
  });
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return (res.body as Doc).sessionId as string;
}

async function job(
  projectId: string,
  runId: string,
  type: string,
  status: 'queued' | 'dispatched',
): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO jobs (id, project_id, pipeline_run_id, created_by, type, status, payload, device_id)
    VALUES (${id}, ${projectId}, ${runId}, ${world.ownerId}, ${type}, ${status},
            ${JSON.stringify({ promptString: 'build the next wave' })}::jsonb,
            ${status === 'dispatched' ? world.box : null})`);
  return id;
}

async function run(projectId: string, kind: string, version: string | null = null) {
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, release_version, metadata)
    VALUES (${id}, ${projectId}, ${kind}, 'running', now(), ${version},
            ${JSON.stringify(version ? { source: 'release-batch' } : {})}::jsonb)`);
  return id;
}

/** A status written as the kernel writes it: the case is what a prepare reads, not how the job ended. */
async function kernel(statement: ReturnType<typeof sql>) {
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  await withKernelMarker(db, (tx) => tx.execute(statement));
}

const prepare = async (jobId: string, sessionId: string) => {
  const res = await api(world.pat, 'POST', '/api/devices/me/pool/prepare', { jobId, sessionId });
  return { status: res.status, said: JSON.stringify(res.body) };
};

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const { mintPat } = await import('../../src/credentials/pat.js');
  world.ownerId = (await createTestUser({ verified: true })).id;
  world.release.projectId = (await createTestProject(world.ownerId)).id;
  world.builders.projectId = (await createTestProject(world.ownerId)).id;
  world.box = await createTestDevice(world.ownerId, { name: BOX });
  for (const p of [world.release.projectId, world.builders.projectId]) {
    await addProjectMember(p, world.ownerId, 'admin');
    await bindTestRunner(p, world.box);
  }
  world.pat = (
    await mintPat({
      permissions: ['*'],
      userId: world.ownerId,
      name: 'box-release-waits',
      deviceId: world.box,
      projectIds: [world.release.projectId, world.builders.projectId],
    })
  ).plaintext;
  await master(world.release.projectId);
  world.builders.sessionId = await master(world.builders.projectId);
  world.builders.runId = await run(world.builders.projectId, 'interactive');
  // the cap full of builders: both of the box's job panes held by the next wave's work
  world.builders.held = [
    await job(world.builders.projectId, world.builders.runId, 'custom', 'dispatched'),
    await job(world.builders.projectId, world.builders.runId, 'custom', 'dispatched'),
  ];
  world.release.runId = await run(world.release.projectId, 'system', '0.22.0');
  world.release.jobId = await job(
    world.release.projectId,
    world.release.runId,
    'release_batch',
    'queued',
  );
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('an approved release run is not held behind builders (ISS-2244)', () => {
  it("refuses a builder's prepare by name while the release waits, before and after a pane frees", async () => {
    const next = await job(world.builders.projectId, world.builders.runId, 'custom', 'queued');
    const full = await prepare(next, world.builders.sessionId);
    expect(full.status, full.said).toBe(409);
    expect(full.said).toContain('RELEASE_WAITS_ON_THIS_BOX');
    expect(full.said).toContain(world.release.jobId);
    await kernel(sql`
      UPDATE jobs SET status = 'completed', finished_at = now() WHERE id = ${world.builders.held[0]}`);
    const freed = await prepare(next, world.builders.sessionId);
    expect(freed.status, "the freed pane is the release job's, not the next builder's").toBe(409);
    expect(freed.said).toContain('RELEASE_WAITS_ON_THIS_BOX');
    await expect(
      refuseWhileReleaseWaits(
        { id: world.release.jobId, type: 'release_batch', projectId: world.release.projectId },
        world.box,
      ),
    ).resolves.toBeUndefined();
    await kernel(sql`
      UPDATE jobs SET status = 'dispatched', finished_at = NULL WHERE id = ${world.builders.held[0]}`);
  });

  it("names the box, its max_job_panes and the job's place in line on the release's page", async () => {
    const view = (await releaseJobsOf([world.release.runId])).get(world.release.runId);
    expect(view).toMatchObject({
      state: 'queued',
      wait: { box: BOX, inUse: 2, max: 2, position: 1, queued: 1 },
    });
    const says = sayEn(releaseJobAct(view ?? { state: 'none' }));
    expect(says).toContain(`a job pane on ${BOX}: 2 of 2 held (its max_job_panes)`);
    expect(says).toContain('release 1 of 1 in line');
    expect(says).not.toContain('waiting for a free slot');
  });

  it("reads the queued release run as the box's to start, never the master's to dispatch", async () => {
    await db.execute(sql`UPDATE runners SET last_seen_at = now() WHERE device_id = ${world.box}`);
    const res = await api(
      await userToken(world.ownerId),
      'GET',
      `/api/projects/${world.release.projectId}/runs/standing/${world.release.runId}`,
    );
    const said = JSON.stringify(res.body);
    expect(res.status, said).toBe(200);
    expect(said).toContain('takes its box');
    expect(said).not.toContain('dispatch it');
  });
});
