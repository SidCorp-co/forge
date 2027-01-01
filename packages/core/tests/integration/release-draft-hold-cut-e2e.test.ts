// @direct-test-of packages/core/src/release-batch/draft-hold-cut.ts
// @direct-test-of packages/core/src/release-batch/create.ts
// @direct-test-of packages/core/src/release-batch/release-sweep.ts
// @direct-test-of packages/core/src/schedules/release-batch-run.ts
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { RELEASE_REST_CARDS } from '../../src/release-batch/cards.js';
import { nextDraftVersion } from '../../src/release-batch/draft-version.js';
import { sweepAutomaticReleases } from '../../src/release-batch/release-sweep.js';
import { runScheduledReleaseCut } from '../../src/schedules/release-batch-run.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser, rows, truncateAll } from '../helpers/factories.js';
import { CUT_AT_ONCE, declareCutoff } from '../helpers/release-cutoff-world.js';
import { declareProductionDocument, fakeCoolify, releaseWorld } from '../helpers/release-world.js';

const SERVING = '33637c612ef15be6f924520c0d201a0889d8ed7e';
const APP = { id: 't-app', label: 'App', resourceUuid: 'app-uuid' };
const MINUTE = 60_000;
const DAY = 86_400_000;

let projectId: string;
let ownerId: string;
let token: string;
const coolify = fakeCoolify();
const fx = releaseWorld(() => ({ projectId, ownerId }));

beforeAll(async () => {
  testEnv();
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
  const bindingId = await fx.declareProduction({ baseUrl: coolify.url(), targets: [APP] });
  await declareProductionDocument({ projectId, ownerId, bindingId, trigger: 'on-land' });
  coolify.applications.clear();
  coolify.deployed(APP.resourceUuid, 'dep-1', SERVING, '2026-11-07T11:00:00Z');
  fx.serve(SERVING);
  await fx.seedReleaseRunner();
  await declareCutoff(projectId, CUT_AT_ONCE);
});

let landings = 0;

async function recorded(): Promise<string> {
  const id = await fx.insertIssue('awaiting_release', undefined, true, ['it works']);
  landings += 1;
  const commit = `ab12${String(landings).padStart(36, '0')}`;
  await db.execute(sql`UPDATE issues SET merged_commit_sha = ${commit} WHERE id = ${id}`);
  return id;
}

async function draftVersion(): Promise<string> {
  const list = await api(token, 'GET', `/api/projects/${projectId}/releases`);
  const draft = (list.body.releases as Array<{ version: string; state: string }>).find(
    (r) => r.state === 'draft',
  );
  if (!draft) throw new Error(`no draft: ${JSON.stringify(list.body)}`);
  return draft.version;
}

async function standing(version: string, body: Record<string, unknown>): Promise<void> {
  const r = await api(
    token,
    'POST',
    `/api/projects/${projectId}/releases/${version}/standing`,
    body,
  );
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
}

const WHY = 'the owner reads the migration first';
const CONDITION = 'the owner has read the migration';

describe('a held next cut (ISS-2279 c56)', () => {
  it('stops the sweep and a scheduled tick, the issue naming the hold, and resumes on its lift', async () => {
    const held = await recorded();
    const version = await draftVersion();
    await standing(version, { decision: 'hold', why: WHY, condition: CONDITION });

    const swept = await sweepAutomaticReleases(new Date(Date.now() + MINUTE));
    expect(swept).toMatchObject({ projectsCut: 0, issuesCut: 0 });
    expect((await fx.stored(held)).claim, 'the sweep cut held work').toBeNull();
    const hold = await fx.holdOf(held);
    expect(hold?.code).toBe('RELEASE_DRAFT_HELD');
    expect(hold?.reason).toContain(WHY);
    expect(hold?.reason).toContain(CONDITION);
    expect(hold?.waitingFor).toMatch(/hold/);

    const tick = await runScheduledReleaseCut({ projectId, userId: ownerId, cutAs: 'automatic' });
    expect(tick).toMatchObject({ status: 'skipped', code: 'RELEASE_DRAFT_HELD' });
    expect(tick.output).toContain(WHY);
    expect((await fx.stored(held)).claim, 'a scheduled tick cut held work').toBeNull();

    await standing(version, { decision: 'lift', why: 'the owner read it' });
    const resumed = await sweepAutomaticReleases(new Date(Date.now() + 2 * MINUTE));
    expect(resumed).toMatchObject({ projectsCut: 1, issuesCut: 1 });
    expect((await fx.stored(held)).claim).not.toBeNull();
    expect(await fx.holdOf(held)).toBeNull();
  });

  it('resumes once a dated hold’s day has passed', async () => {
    const held = await recorded();
    const version = await draftVersion();
    await standing(version, {
      decision: 'hold',
      why: WHY,
      until: new Date(Date.now() + DAY).toISOString(),
    });

    expect(await sweepAutomaticReleases(new Date(Date.now() + MINUTE))).toMatchObject({
      issuesCut: 0,
    });
    expect((await fx.holdOf(held))?.code).toBe('RELEASE_DRAFT_HELD');

    await db.execute(sql`
      UPDATE release_draft_holds SET until = now() - interval '1 minute'
       WHERE project_id = ${projectId} AND lifted_at IS NULL`);
    expect(await sweepAutomaticReleases(new Date(Date.now() + 2 * MINUTE))).toMatchObject({
      issuesCut: 1,
    });
    expect((await fx.stored(held)).claim).not.toBeNull();
  });

  it('is taken before anything waits, by the next cut’s version, and holds what lands under it (ISS-2279 c28)', async () => {
    const next = await nextDraftVersion(projectId);
    const wrong = await api(token, 'POST', `/api/projects/${projectId}/releases/9.9.9/standing`, {
      decision: 'hold',
      why: WHY,
      condition: CONDITION,
    });
    expect(wrong.status).toBe(404);
    expect(JSON.stringify(wrong.body)).toContain('RELEASE_STANDING_UNKNOWN');
    expect(JSON.stringify(wrong.body)).toContain(`or ${next} to hold the next cut`);
    await standing(next, {
      decision: 'hold',
      why: 'the judges read the served build',
      until: new Date(Date.now() + DAY).toISOString(),
    });

    const held = await recorded();
    expect(await sweepAutomaticReleases(new Date(Date.now() + MINUTE))).toMatchObject({
      issuesCut: 0,
    });
    expect((await fx.holdOf(held))?.code).toBe('RELEASE_DRAFT_HELD');

    await standing(await draftVersion(), { decision: 'lift', why: 'the judges are done' });
    expect(await sweepAutomaticReleases(new Date(Date.now() + 2 * MINUTE))).toMatchObject({
      issuesCut: 1,
    });
  });

  it('a dated hold placed on a draft that already exists holds what lands after it (ISS-2279 c28)', async () => {
    const first = await recorded();
    await standing(await draftVersion(), {
      decision: 'hold',
      why: 'the judges read the served build',
      until: new Date(Date.now() + DAY).toISOString(),
    });
    const second = await recorded();

    expect(await sweepAutomaticReleases(new Date(Date.now() + MINUTE))).toMatchObject({
      issuesCut: 0,
    });
    const tick = await runScheduledReleaseCut({ projectId, userId: ownerId, cutAs: 'automatic' });
    expect(tick).toMatchObject({ status: 'skipped', code: 'RELEASE_DRAFT_HELD' });
    for (const id of [first, second]) {
      expect((await fx.stored(id)).claim, 'a landing broke the dated hold').toBeNull();
      expect((await fx.holdOf(id))?.code).toBe('RELEASE_DRAFT_HELD');
    }
  });

  it('lets a cut by hand through, saying a hold stood', async () => {
    const held = await recorded();
    const version = await draftVersion();
    await standing(version, { decision: 'hold', why: WHY, condition: CONDITION });

    const r = await api(token, 'POST', `/api/projects/${projectId}/release-batches`, {
      issueIds: [held],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.heldOver).toMatchObject({ why: WHY, until: `while ${CONDITION}` });
    const [run] = await rows<{ over: { why: string } | null }>(sql`
      SELECT metadata -> 'cutOverHold' AS over FROM pipeline_runs WHERE id = ${String(r.body.runId)}`);
    expect(run?.over?.why).toBe(WHY);
  });

  it('names the hold on the cut door’s card as the way to stop the next cut', () => {
    const card = RELEASE_REST_CARDS['POST /api/projects/:projectId/release-batches'];
    const said = card.situations.map((s) => s.do).join(' ');
    expect(said).toMatch(/releases\/:version\/standing with `decision: "hold"`/);
  });
});
