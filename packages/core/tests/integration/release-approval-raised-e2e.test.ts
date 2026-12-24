/**
 * ISS-2088: landed work nobody asked approval for has Forge ask its approver, once, and name them.
 *
 * @direct-test-of packages/core/src/release-batch/approval-ask.ts
 * @direct-test-of packages/core/src/release-batch/release-sweep.ts
 * @direct-test-of packages/core/src/release-batch/release-sweep-candidates.ts
 * @direct-test-of packages/core/src/release-batch/approvals.ts
 * @direct-test-of packages/core/src/release-batch/release-deciders.ts
 * @direct-test-of packages/core/src/release-batch/release-view.ts
 * @direct-test-of packages/core/src/release-batch/unstarted-recovery.ts
 * @direct-test-of packages/core/src/release-batch/waiting-issues.ts
 * @direct-test-of packages/core/src/issues/standing-release.ts
 * @direct-test-of packages/core/src/issues/standing-read.ts
 * @direct-test-of packages/core/src/issues/standing-rows.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { withKernelMarker } from '../../src/db/kernel-marker.js';
import { readIssueStanding } from '../../src/issues/standing-read.js';
import { requestApproval } from '../../src/release-batch/approvals.js';
import { readRelease } from '../../src/release-batch/release-read.js';
import { sweepAutomaticReleases } from '../../src/release-batch/release-sweep.js';
import { recoverUnstartedReleaseBatches } from '../../src/release-batch/unstarted-recovery.js';
import { releaseHoldOf } from '../../src/support/ops-release-holds.js';
import { projectWaits } from '../../src/support/wait-reminder-waits.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestProject,
  createTestUser,
  rows,
  seedIssueStatus,
  truncateAll,
} from '../helpers/factories.js';
import { declareControls } from '../helpers/project-controls.js';
import { registerAllIntegrations, releaseWorld } from '../helpers/release-world.js';

// the approval names the head of the branch production builds (ISS-2208): a world with no source host reads no head
// and is refused RELEASE_DEPLOY_HEAD_UNKNOWN, so this world reads one the approved build is ahead of.
vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
  resolveSourceHost: async () => ({
    provider: 'github',
    fullName: 'acme/sidpeak',
    branchHead: async () => 'a'.repeat(40),
    compareFiles: async () => ({ status: 'ahead', files: [] }),
  }),
}));

const LANDED = 'dce6f354c0b7a1e2d3f4a5b6c7d8e9f0a1b2c3d4';
const APP = { id: 't-app', label: 'App', resourceUuid: 'app-uuid' };
const HOUR = 60 * 60_000;
const RULE =
  'ISS-2088: landed work past 2 h on a project whose releases need approval, with no request open, has one raised to its decider';

let projectId = '';
let ownerId = '';
const fx = releaseWorld(() => ({ projectId, ownerId }));

const asks = () =>
  rows<{
    run_id: string;
    asked_as: string;
    decision: string | null;
    evidence_commit: string;
    evidence_reading: string;
  }>(sql`SELECT run_id, asked_as, decision, evidence_commit, evidence_reading
           FROM release_approvals WHERE project_id = ${projectId} ORDER BY requested_at`);

const requireApproval = (required: boolean) =>
  db.execute(sql`
    UPDATE project_config_documents
       SET document = jsonb_set(document, '{release,approval,required}', to_jsonb(${required}::boolean))
     WHERE project_id = ${projectId}`);

const landedAgo = (id: string, hours: number) =>
  db.execute(sql`
    UPDATE issues SET merged_at = ${new Date(Date.now() - hours * HOUR).toISOString()}::timestamptz
     WHERE id = ${id}`);

const waiting = (hours: number) =>
  fx.judgedRow(LANDED, new Date(Date.now() - hours * HOUR).toISOString());

const seqOf = async (id: string) =>
  Number((await rows<{ n: number }>(sql`SELECT iss_seq AS n FROM issues WHERE id = ${id}`))[0]?.n);

const versionOf = async (runId: string) =>
  String(
    (
      await rows<{ v: string }>(
        sql`SELECT release_version AS v FROM pipeline_runs WHERE id = ${runId}`,
      )
    )[0]?.v,
  );

const standingOf = async (id: string) =>
  (await readIssueStanding(projectId, await seqOf(id)))?.standing.waitingOn;

const nobodyMayApprove = () =>
  db.execute(sql`UPDATE users SET kind = 'agent' WHERE id = ${ownerId}`);

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  registerAllIntegrations();
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  await db.execute(sql`UPDATE users SET display_name = 'Roto' WHERE id = ${ownerId}`);
  projectId = (await createTestProject(ownerId)).id;
  await fx.declareProduction({ baseUrl: 'http://coolify.invalid', targets: [APP] }, 'none');
  await requireApproval(true);
  await fx.seedReleaseRunner();
});

describe('landed work nobody asked approval for (ISS-2088)', () => {
  it('raises the approval request itself past two hours, once, with no agent act', async () => {
    const id = await waiting(3);

    const first = await sweepAutomaticReleases();

    const raised = await asks();
    expect(raised, RULE).toHaveLength(1);
    expect(raised[0]).toMatchObject({
      asked_as: 'automatic',
      decision: null,
      evidence_commit: LANDED,
    });
    expect(raised[0]?.evidence_reading).toContain('Forge raised this');
    expect(first.approvalsRaised).toBe(1);
    expect((await fx.stored(id)).claim).toBe(raised[0]?.run_id);

    expect((await sweepAutomaticReleases()).approvalsRaised).toBe(0);
    expect(await asks(), 'a second sweep asks nothing more').toHaveLength(1);
  });

  it('names its approver on the issue, the release and in the room, and never as the asker', async () => {
    const id = await waiting(3);
    await sweepAutomaticReleases();
    const version = await versionOf((await asks())[0]?.run_id ?? '');

    const issue = await standingOf(id);
    expect(issue).toMatchObject({ kind: 'person', who: 'Roto' });
    expect(issue?.rule).toBe(`waiting for approval of release ${version} by Roto`);

    await seedIssueStatus(id, 'closed');
    expect(await standingOf(id)).toMatchObject({ kind: 'person', who: 'Roto', rule: issue?.rule });

    const release = await readRelease(projectId, version, null);
    expect(release.waitingOn).toMatchObject({ kind: 'person', who: 'Roto' });
    expect(release.approvals.at(-1)?.requestedBy).toMatchObject({ name: 'Forge', kind: 'agent' });

    const room = await releaseHoldOf(projectId, version);
    expect(JSON.stringify(room)).toContain('waits on Roto');

    const waits = await projectWaits(projectId, 'p', null, new Date());
    expect(waits.map((w) => [w.ask.includes(version), w.owes.map((o) => o.name)])).toContainEqual([
      true,
      ['Roto'],
    ]);
  });

  it('raises none where a request is already open', async () => {
    const id = await waiting(3);
    const { runId } = await fx.claim([id]);
    await requestApproval({
      projectId,
      runId,
      userId: ownerId,
      body: { evidence: { commit: LANDED, reading: 'read by its run' } },
    });
    await db.execute(
      sql`UPDATE pipeline_runs SET started_at = now() - interval '3 hours' WHERE id = ${runId}`,
    );

    expect((await sweepAutomaticReleases()).approvalsRaised).toBe(0);
    expect(await asks()).toMatchObject([{ asked_as: 'person' }]);
  });

  it('asks for a release already cut that nobody asked approval for, once its run had time to', async () => {
    const id = await waiting(3);
    const { runId } = await fx.claim([id]);
    expect((await sweepAutomaticReleases()).approvalsRaised, 'its run may still ask').toBe(0);

    await db.execute(
      sql`UPDATE pipeline_runs SET started_at = now() - interval '1 hour' WHERE id = ${runId}`,
    );
    expect((await sweepAutomaticReleases()).approvalsRaised).toBe(1);
    expect(await asks()).toMatchObject([{ run_id: runId, asked_as: 'automatic' }]);
    expect((await sweepAutomaticReleases()).approvalsRaised).toBe(0);
  });

  it('raises none before two hours, where no approval is required, or where its gate holds nothing', async () => {
    const id = await waiting(1);
    expect((await sweepAutomaticReleases()).approvalsRaised).toBe(0);
    expect((await fx.stored(id)).claim).toBeNull();

    await landedAgo(id, 3);
    await requireApproval(false);
    expect((await sweepAutomaticReleases()).approvalsRaised).toBe(0);

    await requireApproval(true);
    await declareControls(projectId, ownerId, {
      gates: { overrides: { release_approval: 'off' } },
    });
    expect((await sweepAutomaticReleases()).approvalsRaised).toBe(0);

    expect(await asks()).toEqual([]);
    expect((await fx.stored(id)).claim).toBeNull();
    expect(await fx.holdOf(id)).toBeNull();
  });

  it('refuses by name where nobody may approve, cutting nothing', async () => {
    const id = await waiting(3);
    await nobodyMayApprove();

    expect((await sweepAutomaticReleases()).approvalsRaised).toBe(0);

    expect(await asks()).toEqual([]);
    expect((await fx.stored(id)).claim).toBeNull();
    const held = await fx.holdOf(id);
    expect(held).toMatchObject({ code: 'RELEASE_DECIDER_UNNAMED', owes: 'human' });
    expect(held?.reason).toContain('releases.approve');
    expect((await standingOf(id))?.rule).toContain('names nobody who may');
  });

  it('says nobody holds the approval on a release already cut, rather than leaving it to the master', async () => {
    const id = await waiting(3);
    const { runId } = await fx.claim([id]);
    await db.execute(
      sql`UPDATE pipeline_runs SET started_at = now() - interval '1 hour' WHERE id = ${runId}`,
    );
    await nobodyMayApprove();

    expect((await sweepAutomaticReleases()).approvalsRaised).toBe(0);
    const release = await readRelease(projectId, await versionOf(runId), null);
    expect(release.waitingOn).toMatchObject({ kind: 'none', who: 'Nobody' });
  });

  it('does not ask again over work its approver returned until something lands after it', async () => {
    const id = await waiting(4);
    await sweepAutomaticReleases();
    const runId = (await asks())[0]?.run_id ?? '';
    await db.execute(sql`
      UPDATE release_approvals SET decision = 'returned', reason = 'the price is wrong',
             decided_by_user = ${ownerId}, decided_at = now() - interval '3 hours' WHERE run_id = ${runId}`);
    await db.execute(sql`UPDATE issues SET release_batch_run_id = NULL WHERE id = ${id}`);
    await withKernelMarker(db, async (tx) => {
      await tx.execute(sql`
        UPDATE pipeline_runs SET finished_at = now() - interval '3 hours', status = 'cancelled'
         WHERE id = ${runId}`);
      await tx.execute(sql`
        UPDATE jobs SET finished_at = now(), status = 'cancelled' WHERE pipeline_run_id = ${runId}`);
    });

    expect((await sweepAutomaticReleases()).approvalsRaised).toBe(0);
    const held = await fx.holdOf(id);
    expect(held?.code).toBe('RELEASE_APPROVAL_RETURNED');
    expect(held?.reason).toContain('the price is wrong');

    await landedAgo(id, 2.5);
    expect((await sweepAutomaticReleases()).approvalsRaised).toBe(1);
  });

  it('keeps a release whose job no box took while its approver has not decided', async () => {
    const id = await waiting(3);
    await sweepAutomaticReleases();
    const runId = (await asks())[0]?.run_id ?? '';
    await db.execute(
      sql`UPDATE jobs SET queued_at = now() - interval '2 hours' WHERE pipeline_run_id = ${runId}`,
    );

    await recoverUnstartedReleaseBatches();

    expect((await fx.stored(id)).claim, 'the ask still waits on its approver').toBe(runId);
  });
});
