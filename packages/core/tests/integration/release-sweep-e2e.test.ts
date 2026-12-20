/**
 * ISS-1117 — the ISS-1139/ISS-1114 reproduction, against real Postgres: an issue at
 * `awaiting_release` with a criterion whose latest verdict is `skipped` is left exactly where it is
 * by `sweepAutomaticReleases`, on a project that has otherwise opted all the way into "nobody
 * presses release", while its earned neighbour is cut.
 *
 * ISS-1340: an issue whose only landing is a commit its repository answered it does not hold is
 * drafted into no release and held naming the route.
 *
 * @direct-test-of packages/core/src/release-batch/release-sweep.ts
 * @direct-test-of packages/core/src/issues/landing-not-held.ts
 * @direct-test-of packages/core/src/release-batch/landing-not-held-hold.ts
 * @direct-test-of packages/core/src/release-batch/no-criteria-hold.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { recordMarkTrail } from '../../src/issues/mark-trail.js';
import { collectReleaseBlockers } from '../../src/release-batch/blockers.js';
import { sweepAutomaticReleases } from '../../src/release-batch/release-sweep.js';
import { readServingNow } from '../../src/release-batch/serving-reading.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser, truncateAll } from '../helpers/factories.js';
import { declareControls } from '../helpers/project-controls.js';
import {
  AT_RELEASE,
  declareProductionDocument,
  fakeCoolify,
  PRODUCTION_PROBE,
  releaseWorld,
  seedProductionDeployTrigger,
  seedProjectDocument,
  verdictComment,
} from '../helpers/release-world.js';

// `dev` as sidcorp-mail's ISS-5 saw it: its landing, a later dev head holding it (3c9aa69, after the
// fix e52423c landed under ISS-6), and a commit on no line that holds it
const H = vi.hoisted(() => {
  const landed = 'dce6f354c0b7a1e2d3f4a5b6c7d8e9f0a1b2c3d4';
  const later = '3c9aa6900000000000000000000000000000e523';
  const aside = 'a51de00000000000000000000000000000000b2c';
  const holds: Record<string, readonly string[]> = { [later]: [later, landed], [aside]: [aside] };
  return { landed, later, aside, holds };
});

vi.mock('../../src/release-batch/ancestry-source.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/release-batch/ancestry-source.js')>()),
  ancestrySourceFor: async () => ({
    kind: 'box',
    why: 'the planted box',
    reader: {
      async ask(pairs: readonly { commit: string; release: string }[]) {
        const out = new Map<string, boolean | { unread: string }>();
        for (const p of pairs) {
          const held = H.holds[p.release];
          out.set(
            `${p.commit}@${p.release}`,
            held ? held.includes(p.commit) : { unread: 'no history' },
          );
        }
        return out;
      },
      witness: () => ({ via: 'source-host' }),
    },
  }),
}));

const SERVING = '33637c612ef15be6f924520c0d201a0889d8ed7e';
/** A runtime that is not that one: the head a repair replaced, as ISS-1185 carried it. */
const REPLACED = '34450f4420ae4a3b6de40b6d3cfb2b0e66aa2f51';
/** The landing commit: a source, which no deployment answers. */
const LANDED = H.landed;
const APP = { id: 't-app', label: 'App', resourceUuid: 'app-uuid' };

function verdictBlock(criterion: number, verdict: string, at = `runtime: ${SERVING}`): string {
  return [
    `criterion: ${criterion}`,
    `verdict: ${verdict}`,
    at,
    'evidence: judge-evidence.txt',
    'why: exercised directly',
    'judge: qa',
    'judge-from: inherited',
  ].join('\n');
}

let projectId: string;
let ownerId: string;
let bindingId: string;
const coolify = fakeCoolify();
const fx = releaseWorld(() => ({ projectId, ownerId }));
const { stored, holdOf } = fx;

/** A waiting row with `n` criteria, landed at `LANDED`, carrying `blocks` as its verdicts. */
async function waitingRow(n: number, blocks: string[]): Promise<string> {
  const id = await fx.insertIssue(
    'awaiting_release',
    undefined,
    true,
    Array.from({ length: n }, (_, i) => `criterion ${i + 1}`),
  );
  const landing = JSON.stringify({ landing: { head: LANDED, deployment: SERVING } });
  await db.execute(sql`UPDATE issues SET session_context = ${landing}::jsonb WHERE id = ${id}`);
  await fx.postVerdict(id, verdictComment(blocks));
  return id;
}

/** The row's mark claims `commit`, read by the repository as `outcome`: the trail record a mark writes. */
async function markedAt(id: string, commit: string, outcome: string, code: string): Promise<void> {
  await db.transaction((tx) =>
    recordMarkTrail(tx, {
      issueId: id,
      actor: { type: 'user', id: ownerId, agency: 'agent' },
      commentId: randomUUID(),
      op: 'mark',
      target: 'main',
      commit,
      stamped: true,
      said: { commit, target: 'main' },
      run: null,
      commitReading: {
        commit,
        outcome,
        code,
        detail: `commit ${commit} is not an object in acme/forge`,
      } as never,
    }),
  );
}

// a commit verdict emits `verdict.recorded`, whose delivery job needs the queue the server boots
beforeAll(async () => {
  testEnv();
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser()).id;
  projectId = (await createTestProject(ownerId)).id;
  // REQ-79 r6: release_criteria is strict's now; this test asks for it
  await declareControls(projectId, ownerId, { delivery: { verdictsRequired: true } });
  bindingId = await fx.declareProduction({ baseUrl: coolify.url(), targets: [APP] });
  // work lands on the branch production deploys from, so landing IS deploying production and a
  // criterion is earned at what production serves (the sidcorp-mail shape below crosses a promotion)
  await declareProductionDocument({ projectId, ownerId, bindingId, trigger: 'on-land' });
  coolify.applications.clear();
  coolify.deployed(APP.resourceUuid, 'dep-1', SERVING, '2026-09-29T11:00:00Z');
  fx.serve(SERVING);
  await fx.seedReleaseRunner();
});

describe('release sweep (ISS-1117)', () => {
  it('cuts the earned issue and leaves the ISS-1139-shaped skipped one untouched, held', async () => {
    const earnedId = await waitingRow(2, [verdictBlock(1, 'pass'), verdictBlock(2, 'pass')]);
    const unearnedId = await waitingRow(2, [verdictBlock(1, 'pass'), verdictBlock(2, 'skipped')]);
    const before = await stored(unearnedId);

    const result = await sweepAutomaticReleases();

    expect(result).toMatchObject({ issuesCut: 1, issuesExcluded: 1, projectsCut: 1 });
    const earned = await stored(earnedId);
    expect(earned).toMatchObject(AT_RELEASE);
    expect(earned.claim).not.toBeNull();
    expect(await stored(unearnedId)).toEqual(before);
    expect((await holdOf(unearnedId))?.code).toBe('RELEASE_CRITERIA_UNEARNED');
    expect((await holdOf(unearnedId))?.reason).toContain('criterion 2');
    expect(await holdOf(earnedId)).toBeNull();
  });

  it('cuts a release for a project that declares no probe, writing no hold (ISS-1321)', async () => {
    await declareProductionDocument({
      projectId,
      ownerId,
      bindingId,
      probes: 'none',
      trigger: 'on-land',
    });
    const id = await waitingRow(1, [verdictBlock(1, 'pass')]);

    const result = await sweepAutomaticReleases();

    expect(result.issuesCut).toBe(1);
    expect(await stored(id)).toMatchObject(AT_RELEASE);
    expect(await holdOf(id)).toBeNull();
  });

  // ISS-1340 (FB-750): ISS-1339's only landing was forge-plugin's c49b46a, which its repository
  // answered it does not hold, and the sweep drafted forge 0.4.0-dev.742 for it, which never shipped
  // ISS-1989 (FB-1052): a row at awaiting_release with no live criterion is closed by no release, so no
  // draft forms around it: it is held once, naming the route, and the tick after changes nothing
  it('drafts no release around an issue with no criterion, holding it once on the route', async () => {
    const bare = await fx.insertIssue('awaiting_release', undefined, true, []);
    const good = await waitingRow(1, [verdictBlock(1, 'pass')]);

    const first = await sweepAutomaticReleases();
    expect(first.issuesCut).toBe(1);
    expect((await stored(good)).claim).not.toBeNull();
    const after = await stored(bare);
    expect(after.claim).toBeNull();
    expect(after.status).toBe('awaiting_release');
    const held = await holdOf(bare);
    expect(held?.code).toBe('RELEASE_NO_CRITERIA');
    expect(held?.owes).toBe('agent');
    expect(held?.reason).toContain(`PUT /api/issues/${bare}/criteria`);

    const second = await sweepAutomaticReleases();
    expect(second.holdsWritten, 'the same hold is not written again').toBe(0);
    expect((await stored(bare)).claim).toBeNull();
  });

  it('drafts no release for an issue whose only landing its repository does not hold, holding it on the route', async () => {
    const notHeld = await waitingRow(1, [verdictBlock(1, 'pass')]);
    const unread = await waitingRow(1, [verdictBlock(1, 'pass')]);
    const foreign = 'c49b46a'.padEnd(40, '0');
    await markedAt(notHeld, foreign, 'not_found', 'COMMIT_NOT_IN_REPOSITORY');
    // a repository that could not be read says nothing about the commit: weighed as before
    await markedAt(unread, 'e'.repeat(40), 'unread', 'COMMIT_UNVERIFIED');

    const result = await sweepAutomaticReleases();

    expect(result.issuesCut).toBe(1);
    expect((await stored(unread)).claim).not.toBeNull();
    const after = await stored(notHeld);
    expect(after.claim).toBeNull();
    expect(after.status).toBe('awaiting_release');
    const held = await holdOf(notHeld);
    expect(held?.code).toBe('RELEASE_LANDING_NOT_HELD');
    expect(held?.owes).toBe('agent');
    expect(held?.reason).toContain(`only landing is commit ${foreign}`);
    expect(held?.reason).toContain(
      "land this project's half here, at least its changelog fragment, and mark at that commit",
    );
  });

  it('touches nothing when every waiting issue is unearned', async () => {
    const id = await waitingRow(1, [verdictBlock(1, 'skipped')]);
    const before = await stored(id);

    const result = await sweepAutomaticReleases();

    expect(result).toMatchObject({ issuesCut: 0, issuesExcluded: 1, projectsCut: 0 });
    expect(await stored(id)).toEqual(before);
  });

  it('leaves an issue whose every criterion passed at a runtime a repair replaced', async () => {
    const id = await waitingRow(2, [
      verdictBlock(1, 'pass', `runtime: ${REPLACED}`),
      verdictBlock(2, 'pass', `runtime: ${REPLACED}`),
    ]);
    const before = await stored(id);

    const result = await sweepAutomaticReleases();

    expect(result).toMatchObject({ issuesCut: 0, issuesExcluded: 1 });
    expect(await stored(id)).toEqual(before);
    expect((await holdOf(id))?.reason).toContain(REPLACED);
  });

  it('holds an issue whose pass names only a source no deployment answers, naming what is served once', async () => {
    const id = await waitingRow(1, [verdictBlock(1, 'pass', `commit: ${LANDED}`)]);
    const before = await stored(id);

    const result = await sweepAutomaticReleases();

    expect(result).toMatchObject({ issuesCut: 0, issuesExcluded: 1 });
    expect(await stored(id)).toEqual(before);
    const reason = String((await holdOf(id))?.reason);
    expect((await holdOf(id))?.code).toBe('RELEASE_CRITERIA_UNEARNED');
    expect(reason).toContain(`criterion 1: judged at ${LANDED}`);
    expect(reason).toContain('which is not a commit this project is serving');
    expect(reason.split(SERVING)).toHaveLength(2);
    // nothing answers whether SERVING holds the landing, so no commit is named to judge at, only the
    // check that tells (ISS-997)
    expect(reason).toContain(`\`git merge-base --is-ancestor ${LANDED} <served>\``);
    expect(reason).not.toContain('judged at a commit this project is serving');
  });

  it('does nothing for a project whose production deploys on request', async () => {
    await seedProductionDeployTrigger(projectId, ownerId, 'on-request');
    const id = await waitingRow(1, [verdictBlock(1, 'pass')]);

    const result = await sweepAutomaticReleases();

    expect(result).toMatchObject({ issuesCut: 0, issuesExcluded: 0, holdsWritten: 0 });
    const after = await stored(id);
    expect(after.status).toBe('awaiting_release');
    expect(after.claim).toBeNull();
  });

  it('skips a row an aborted release left for a person, and weighs its neighbour', async () => {
    const blocked = await waitingRow(1, [verdictBlock(1, 'pass')]);
    const neighbour = await waitingRow(1, [verdictBlock(1, 'skipped')]);
    const { abortBlockedHold, writeReleaseHolds } = await import('../../src/release-batch/hold.js');
    await writeReleaseHolds({
      projectId,
      issueIds: [blocked],
      holdFor: () =>
        abortBlockedHold({
          projectId,
          version: '1.2.3',
          reason: 'the production database needs a person.',
          waitingFor: 'a person to migrate the database',
        }),
      now: new Date(),
    });

    const result = await sweepAutomaticReleases();

    expect(result).toMatchObject({ issuesCut: 0, issuesExcluded: 1 });
    expect((await holdOf(blocked))?.code).toBe('RELEASE_ABORT_BLOCKED');
    expect((await stored(blocked)).claim).toBeNull();
    expect((await holdOf(neighbour))?.code).toBe('RELEASE_CRITERIA_UNEARNED');
  });
});

describe('a finish that cannot close a roster issue does not get it cut again (ISS-811)', () => {
  // agenfold, 2026-10-30: ISS-11 held an open question, so each finish recorded it under `failed`
  // and stamped the release shipped (a finish that closes none now ships, ISS-1586); the issue came back to the gate and the sweep cut it again,
  // releases 0.8.0 to 0.14.0, each a release run that closed nothing.
  it('cuts once, then holds the issue naming the question, and the release reads shipped awaiting verdicts', async () => {
    const id = await waitingRow(1, [verdictBlock(1, 'pass')]);
    const { askQuestion } = await import('../../src/questions/index.js');
    const { finishReleaseBatch } = await import('../../src/release-batch/finish.js');
    const questionId = randomUUID();
    await askQuestion({
      id: questionId,
      projectId,
      issueId: id,
      prompt: 'Is Half half of the large width?',
      blockerKind: 'human',
      answer: { shape: 'free_text', needed: 'the width rule', recommended: 'Half.' },
    });

    expect(await sweepAutomaticReleases()).toMatchObject({ issuesCut: 1 });
    const first = (await stored(id)).claim as string;
    expect(first).toBeTruthy();
    await db.execute(sql`
      INSERT INTO release_attempts (run_id, stage, idempotency_key, verdict, settled_at)
      VALUES (${first}, 'deploy', ${`deploy-${first}`}, 'ok', now())
    `);
    // the agent's finish is the release's record: no probe is read (ISS-851)
    const finished = await finishReleaseBatch(first, {
      type: 'user',
      id: ownerId,
      agency: 'human',
    });
    expect(finished.closed).toEqual([]);
    expect(finished.failed.map((f) => f.id)).toEqual([id]);

    // the next ticks cut nothing: the issue is held, and the hold names the question
    expect(await sweepAutomaticReleases()).toMatchObject({ issuesCut: 0, projectsCut: 0 });
    expect(await sweepAutomaticReleases()).toMatchObject({ issuesCut: 0, projectsCut: 0 });
    expect((await stored(id)).claim).toBeNull();
    const hold = await holdOf(id);
    expect(hold).toMatchObject({ code: 'RELEASE_UNCLOSED_QUESTION', owes: 'human' });
    expect(hold?.waitingFor).toContain(questionId);
    const runs = await db.execute(sql`
      SELECT release_version AS v, release_released_at AS shipped, status FROM pipeline_runs
       WHERE project_id = ${projectId} AND release_version IS NOT NULL
    `);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'completed' });
    expect(runs[0]?.shipped).not.toBeNull();

    // the refusal clearing ends the hold: with the question voided the sweep cuts it again
    const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
    const { agentQuestions } = await import('../../src/db/schema-questions.js');
    const { eq } = await import('drizzle-orm');
    await withKernelMarker(db, (tx) =>
      tx.update(agentQuestions).set({ status: 'void' }).where(eq(agentQuestions.id, questionId)),
    );
    expect(await sweepAutomaticReleases()).toMatchObject({ issuesCut: 1 });
  });
});

// sidcorp-mail (project a417a126), 2026-10-27: work lands on `dev`, production deploys `master` on
// land, and the promotion dev → master IS the release. The hold demanded ISS-1's criteria be earned
// at what production served (225fb35), which can never hold the change before the release that
// promotes it: every waiting issue was held for ever, RELEASE_CRITERIA_UNEARNED. Approval required.
describe('a promotion stands between where work lands and what production deploys', () => {
  async function sidcorpMailShape(judgedOn?: string): Promise<void> {
    await seedProjectDocument(projectId, ownerId, {
      defaultBranch: 'dev',
      promotions: [{ from: 'dev', to: 'master', via: 'merge' }],
      environments: {
        dev: { tier: 'dev', deploysFrom: 'dev', deployment: { mode: 'external' } },
        live: {
          tier: 'production',
          deploysFrom: 'master',
          deployment: { binding: bindingId, trigger: 'on-land' },
          verification: {
            runtime: [
              { type: 'http', url: PRODUCTION_PROBE, path: 'commit', identifies: 'source' },
            ],
          },
        },
      } as never,
      extra: {
        release: { approval: { required: true }, changeRequests: false },
        ...(judgedOn ? { delivery: { verdictsRequired: true, judgedOn } } : {}),
      } as never,
    });
  }

  /** A waiting row merged on `dev` as `LANDED`, carrying `blocks` as its verdicts. */
  async function landedRow(blocks: string[]): Promise<string> {
    const id = await waitingRow(blocks.length, blocks);
    await db.execute(
      sql`UPDATE issues SET merged_commit_sha = ${LANDED}, merged_target = 'dev' WHERE id = ${id}`,
    );
    return id;
  }

  /** ISS-6's landing of the fix at `H.later` on `dev`, recorded after ISS-5's: what says it holds `LANDED`. */
  async function laterLanding(): Promise<void> {
    const id = await fx.insertIssue('closed', undefined, true, []);
    await db.execute(sql`
      UPDATE issues SET merged_commit_sha = ${H.later}, merged_target = 'dev',
                        merged_at = now() + interval '1 minute'
       WHERE id = ${id}
    `);
  }

  it('cuts an issue whose criteria passed at its landing commit, where today it is held', async () => {
    await sidcorpMailShape();
    const id = await landedRow([
      verdictBlock(1, 'pass', `commit: ${LANDED}`),
      verdictBlock(2, 'pass', `commit: ${LANDED}`),
    ]);

    const serving = await readServingNow(projectId);
    const report = await collectReleaseBlockers(projectId, { door: 'batch', serving });
    expect(report.blockers.map((b) => b.code)).not.toContain('RELEASE_CRITERIA_UNEARNED');
    expect(report.warnings.map((w) => w.code)).not.toContain('RELEASE_CRITERIA_HELD_BACK');

    const result = await sweepAutomaticReleases();

    expect(result).toMatchObject({ issuesCut: 1, issuesExcluded: 0 });
    expect(await stored(id)).toMatchObject(AT_RELEASE);
    expect(await holdOf(id)).toBeNull();
  });

  it('counts a runtime verdict at the landing commit on the environment `delivery.judgedOn` names', async () => {
    await sidcorpMailShape('dev');
    const id = await landedRow([verdictBlock(1, 'pass', `runtime: ${LANDED}`)]);

    const result = await sweepAutomaticReleases();

    expect(result).toMatchObject({ issuesCut: 1, issuesExcluded: 0 });
    expect(await holdOf(id)).toBeNull();
  });

  it('still holds an issue judged at what production serves, naming its landing commit', async () => {
    await sidcorpMailShape();
    const id = await landedRow([verdictBlock(1, 'pass', `runtime: ${SERVING}`)]);
    const before = await stored(id);

    const serving = await readServingNow(projectId);
    const report = await collectReleaseBlockers(projectId, { door: 'batch', serving });
    const held = report.blockers.find((b) => b.code === 'RELEASE_CRITERIA_UNEARNED');
    expect(held?.message).toContain('owes criterion 1');
    expect(held?.message).not.toContain('without a person acting');

    const result = await sweepAutomaticReleases();

    expect(result).toMatchObject({ issuesCut: 0, issuesExcluded: 1 });
    expect(await stored(id)).toEqual(before);
    const hold = await holdOf(id);
    expect(hold?.code).toBe('RELEASE_CRITERIA_UNEARNED');
    expect(hold?.reason).toContain(`landing commit \`${LANDED.slice(0, 12)}\``);
    expect(hold?.reason).toContain('`dev`');
    expect(hold?.reason).not.toContain('serving');
  });

  // sidcorp-mail ISS-5, 2026-10-28: held RELEASE_CRITERIA_UNEARNED on C6, which passes at dev
  // 3c9aa69, a later dev head holding its landing 58ecb43; requirement coverage already counted it
  it('cuts an issue whose criterion passed at a later commit that holds its landing', async () => {
    await sidcorpMailShape();
    const id = await landedRow([
      verdictBlock(1, 'pass', `commit: ${LANDED}`),
      verdictBlock(2, 'pass', `commit: ${H.later}`),
    ]);
    await laterLanding();

    const result = await sweepAutomaticReleases();

    expect(result).toMatchObject({ issuesCut: 1, issuesExcluded: 0 });
    expect(await holdOf(id)).toBeNull();
  });

  it('counts a runtime pass on `delivery.judgedOn` at a later commit that holds the landing', async () => {
    await sidcorpMailShape('dev');
    const id = await landedRow([verdictBlock(1, 'pass', `runtime: ${H.later}`)]);
    await laterLanding();

    const result = await sweepAutomaticReleases();

    expect(result).toMatchObject({ issuesCut: 1, issuesExcluded: 0 });
    expect(await holdOf(id)).toBeNull();
  });

  it('still holds a pass at a commit no landing record places after the landing, naming both', async () => {
    await sidcorpMailShape();
    const id = await landedRow([verdictBlock(1, 'pass', `commit: ${H.aside}`)]);

    const result = await sweepAutomaticReleases();

    expect(result).toMatchObject({ issuesCut: 0, issuesExcluded: 1 });
    const hold = await holdOf(id);
    expect(hold?.code).toBe('RELEASE_CRITERIA_UNEARNED');
    expect(hold?.reason).toContain(
      `\`${H.aside.slice(0, 12)}\`, and no record of Forge's says that holds the landing \`${LANDED.slice(0, 12)}\`: no merge mark records a landing at ${H.aside.slice(0, 12)}`,
    );
  });
});
