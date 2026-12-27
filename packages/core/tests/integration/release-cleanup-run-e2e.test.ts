/**
 * A cleanup window's landings reach production with no issue waiting (REQ-158, ISS-2334): a cut naming
 * the cleanup run, by the schedule fire that started it, is taken where the release gate is empty,
 * under the same checks and approval as any cut; no carrier issue is filed or moved; a cut naming
 * neither an issue nor a cleanup run is still refused by name. Its record names its version and tag
 * and lists the cleanup landings past the commit the release before it shipped. Shaped on agenfold's
 * 2026-12-27 cleanup run: seven landings, 5a6b126f..9bcff6a7, with production on an earlier release.
 * Against real Postgres.
 *
 * @direct-test-of packages/core/src/release-batch/create.ts
 * @direct-test-of packages/core/src/release-batch/cleanup-cut.ts
 * @direct-test-of packages/core/src/release-batch/blockers.ts
 * @direct-test-of packages/core/src/release-batch/cleanup-carried.ts
 * @direct-test-of packages/core/src/release-batch/prompt.ts
 * @direct-test-of packages/core/src/cleanup/carried.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import type { TransitionActor } from '../../src/issues/index.js';
import { refusalCodeOf } from '../../src/lib/refusal.js';
import { turnCleanupWindowOn } from '../helpers/cleanup-window.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { releaseWorld } from '../helpers/release-world.js';

let projectId = '';
let ownerId = '';
let windowId = '';
const fx = releaseWorld(() => ({ projectId, ownerId }));
const actor = (): TransitionActor => ({ type: 'user', id: ownerId, agency: 'agent' });

/** What production served before the cleanup window: the commit the earlier release shipped. */
const PREVIOUS = 'e1'.repeat(20);
/** agenfold's seven cleanup landings, oldest first: 5a6b126f..9bcff6a7. */
const LANDINGS = [
  `5a6b126f${'0'.repeat(32)}`,
  ...[1, 2, 3, 4, 5].map((n) => `${n}`.repeat(40)),
  `9bcff6a7${'0'.repeat(32)}`,
];
const HEAD = LANDINGS.at(-1) as string;
const NAMING = {
  name: 'Clearer refusals and rendered conclusions',
  summary:
    'Oversized attachments and machine timeouts now say what went wrong. Run conclusions and decisions render as formatted text.',
};

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  await fx.declareProduction({ baseUrl: 'http://coolify.invalid', targets: [] }, 'none');
  await fx.seedReleaseRunner();
  windowId = await turnCleanupWindowOn(projectId, ownerId);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

async function cut(args: { issueIds?: string[]; cleanupRun?: string; naming?: boolean }) {
  const { createReleaseBatch } = await import('../../src/release-batch/create.js');
  return createReleaseBatch({
    projectId,
    userId: ownerId,
    issueIds: args.issueIds ?? [],
    ...(args.cleanupRun ? { cleanupRun: args.cleanupRun } : {}),
    ...(args.naming === false ? {} : { naming: NAMING }),
  });
}

async function refusalOf(act: Promise<unknown>): Promise<string> {
  return act.then(
    () => 'taken',
    (err: unknown) => refusalCodeOf(err) ?? String(err),
  );
}

/** A fire of the project's cleanup window, reported leaving `head` on `main` where given. */
async function cleanupFire(head: string | null): Promise<string> {
  const [run] = await rows<{ id: string }>(sql`
    INSERT INTO schedule_runs (schedule_id, project_id, trigger, status, started_at, finished_at)
    VALUES (${windowId}, ${projectId}, 'scheduled', 'success', now(), now()) RETURNING id`);
  if (!run) throw new Error('no cleanup fire was opened');
  if (head) {
    await db.execute(sql`
      INSERT INTO cleanup_reports (id, project_id, schedule_run_id, branch, head_sha, result, cleared, remains, covers)
      VALUES (${randomUUID()}, ${projectId}, ${run.id}, 'main', ${head}, 'green', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb)`);
  }
  return run.id;
}

async function releaseRuns(): Promise<number> {
  const [r] = await rows<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM pipeline_runs
     WHERE project_id = ${projectId} AND metadata->>'source' = 'release-batch'`);
  return r?.n ?? 0;
}

async function issueCount(): Promise<{ all: number; atGate: number }> {
  const [r] = await rows<{ all: number; at_gate: number }>(sql`
    SELECT count(*)::int AS all, count(*) FILTER (WHERE status = 'awaiting_release')::int AS at_gate
      FROM issues WHERE project_id = ${projectId}`);
  return { all: r?.all ?? 0, atGate: r?.at_gate ?? 0 };
}

/** The release run finished and stamped shipped at `commit`, as its finish would name it. */
async function ship(runId: string, commit: string): Promise<void> {
  const { finishReleaseBatch } = await import('../../src/release-batch/finish.js');
  await finishReleaseBatch(runId, actor());
  await db.execute(sql`
    UPDATE pipeline_runs
       SET metadata = metadata || jsonb_build_object('finish', jsonb_build_object('state', 'finished', 'commit', ${commit}::text)),
           release_released_at = coalesce(release_released_at, now())
     WHERE id = ${runId}`);
}

describe('a cut naming no cleanup run (ISS-2334 criterion 2)', () => {
  it('is still refused by name where no issue waits, and cuts nothing', async () => {
    expect(await refusalOf(cut({ naming: false }))).toBe('RELEASE_ROSTER_EMPTY');
    expect(await refusalOf(cut({}))).toBe('RELEASE_ROSTER_EMPTY');
    expect(await releaseRuns()).toBe(0);
  });

  it('naming a fire that is no cleanup run of this project, or one that never reported, is refused by name', async () => {
    expect(await refusalOf(cut({ cleanupRun: randomUUID() }))).toBe('RELEASE_CLEANUP_RUN_UNKNOWN');
    expect(await refusalOf(cut({ cleanupRun: await cleanupFire(null) }))).toBe(
      'RELEASE_CLEANUP_UNREPORTED',
    );
    expect(await releaseRuns()).toBe(0);
  });

  it('carrying only cleanup landings, it is refused without the words a user reads', async () => {
    const fire = await cleanupFire(HEAD);
    expect(await refusalOf(cut({ cleanupRun: fire, naming: false }))).toBe(
      'RELEASE_CLEANUP_UNNAMED',
    );
    expect(await releaseRuns()).toBe(0);
  });
});

describe("agenfold's cleanup landings 5a6b126f..9bcff6a7 release on their own (ISS-2334)", () => {
  let fire = '';
  let runId = '';
  let version = '';
  let earlier = '';

  it('an earlier release shipped the commit production served before the cleanup window', async () => {
    const issue = await fx.judgedRow(
      'cd34'.repeat(10),
      new Date(Date.now() - 60_000).toISOString(),
    );
    const first = await fx.claim([issue]);
    await ship(first.runId, PREVIOUS);
    earlier = first.version;
    expect((await issueCount()).atGate).toBe(0);
  });

  it('a cut naming the cleanup run is taken with no issue at awaiting_release, and no carrier issue', async () => {
    fire = await cleanupFire(HEAD);
    const before = await issueCount();
    expect(before.atGate).toBe(0);

    const result = await cut({ cleanupRun: fire });
    runId = result.runId;
    version = result.version;
    expect(result.issueIds).toEqual([]);
    expect(version).not.toBe(earlier);
    expect(await issueCount()).toEqual(before);

    const [run] = await rows<{ metadata: Record<string, unknown> }>(
      sql`SELECT metadata FROM pipeline_runs WHERE id = ${runId}`,
    );
    expect(run?.metadata.cleanup).toEqual({ run: fire, branch: 'main', head: HEAD });
    expect(run?.metadata.issueIds).toEqual([]);
    const [job] = await rows<{ payload: string }>(
      sql`SELECT payload::text AS payload FROM jobs WHERE id = ${result.jobId}`,
    );
    expect(job?.payload).toContain('Cleanup landings in this batch');
    expect(job?.payload).toContain(HEAD);
  });

  it('passes the same release checks: a second cut while it runs is refused BATCH_IN_FLIGHT', async () => {
    const again = await cleanupFire(`${'7'.repeat(40)}`);
    expect(await refusalOf(cut({ cleanupRun: again }))).toBe('BATCH_IN_FLIGHT');
  });

  it('owes the same production approval: its deploy is refused while the project requires one', async () => {
    const { assertApprovalAllowsAttempt } = await import('../../src/release-batch/approvals.js');
    await db.execute(sql`
      UPDATE project_config_documents
         SET document = jsonb_set(document, '{release,approval,required}', 'true'::jsonb)
       WHERE project_id = ${projectId}`);
    try {
      expect(await refusalOf(assertApprovalAllowsAttempt(runId, projectId))).toBe(
        'RELEASE_APPROVAL_REQUIRED',
      );
    } finally {
      await db.execute(sql`
        UPDATE project_config_documents
           SET document = jsonb_set(document, '{release,approval,required}', 'false'::jsonb)
         WHERE project_id = ${projectId}`);
    }
  });

  it('its record names its version and tag and lists the cleanup landings apart from what the earlier release shipped', async () => {
    const { recordRange } = await import('../../src/release-batch/shipped-range.js');
    await recordRange({
      projectId,
      runId,
      version,
      report: {
        base: PREVIOUS,
        head: HEAD,
        changes: [],
        files: [],
        commits: LANDINGS.map((sha, i) => ({
          sha,
          subject: `cleanup landing ${i + 1}`,
          paths: [],
        })),
      },
    });
    await ship(runId, HEAD);

    const { releaseRecordOf } = await import('../../src/release-page/read.js');
    const { detail } = await releaseRecordOf(projectId, version, null);
    expect(detail.version).toBe(version);
    expect(detail.tag?.name).toBe(`v${version}`);
    expect(detail.cleanup).toMatchObject({ run: fire, branch: 'main', head: HEAD });
    expect(detail.cleanup?.landings).toEqual({
      state: 'read',
      since: PREVIOUS,
      commits: LANDINGS.map((sha, i) => ({ sha, subject: `cleanup landing ${i + 1}` })),
    });
    // it carries no issue, so it claims no criterion
    expect(detail.issues).toEqual([]);
    expect(detail.issueCriteria).toEqual([]);
    expect({ name: detail.name, summary: detail.summary }).toEqual(NAMING);
  });

  it('a cleanup run whose head a shipped release already serves has nothing new to cut', async () => {
    expect(await refusalOf(cut({ cleanupRun: await cleanupFire(HEAD) }))).toBe(
      'RELEASE_CLEANUP_NOTHING_NEW',
    );
  });

  it('where an issue waits, a cut naming only the cleanup run is refused naming the waiting issues', async () => {
    const waiting = await fx.judgedRow('ab12'.repeat(10), new Date().toISOString());
    const later = await cleanupFire('8'.repeat(40));
    expect(await refusalOf(cut({ cleanupRun: later }))).toBe('RELEASE_ISSUES_UNNAMED');
    const both = await cut({ cleanupRun: later, issueIds: [waiting] });
    expect(both.issueIds).toEqual([waiting]);
  });
});
