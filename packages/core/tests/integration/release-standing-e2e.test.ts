/**
 * ISS-1770, ISS-1768, ISS-1716, ISS-1703, ISS-1318, ISS-1537: a release's standing has a door. A landed
 * release older than the shipped line is superseded or declared live at `POST releases/:version/standing`
 * and leaves the master's owed line; an act the master keeps waiting is held at the same door; an
 * approval ask where none is owed says so at the ask and is withdrawn by the one who asked. Over REST,
 * real Postgres, on a project whose production deploys from `main` while its landings go to `release/stg`.
 *
 * @direct-test-of packages/core/src/release-batch/release-standing.ts
 * @direct-test-of packages/core/src/release-batch/release-standing-draft.ts
 * @direct-test-of packages/core/src/issues/waiting-for-release.ts
 * @direct-test-of packages/core/src/release-batch/approval-withdraw.ts
 * @direct-test-of packages/core/src/release-batch/master-owed-acts.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { releaseActsHeld } from '../../src/release-batch/master-held-acts.js';
import { releaseActsOwed } from '../../src/release-batch/master-owed-acts.js';
import { api, patToken, userToken } from '../helpers/api.js';
import { plantSource } from '../helpers/cleanup-source.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';
import { declareProductionDocument } from '../helpers/release-world.js';

vi.mock('../../src/integrations/source-host/index.js', async (original) =>
  (await import('../helpers/cleanup-source.js')).mockedSourceHost(await original()),
);

let projectId = '';
let ownerId = '';
let master = '';
let other = '';
const SHA = 'a'.repeat(40);

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  const agentId = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(projectId, agentId, 'admin');
  master = await patToken(agentId, [projectId], 'master');
  other = await userToken(ownerId);
  await declareProductionDocument({
    projectId,
    ownerId,
    bindingId: randomUUID(),
    probes: 'source',
  });
  plantSource(projectId, { main: [SHA] });
});

/** A release recorded landing on release/stg (production deploys from main): landed, nothing deployed it. */
async function landed(version: string, at: string, issueIds: string[] = []) {
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, finished_at, release_version, release_released_at, metadata)
    VALUES (${randomUUID()}, ${projectId}, 'system', 'completed', ${at}, ${at}, ${version}, ${at},
            ${JSON.stringify({ source: 'release-record', verification: 'landed', branch: 'release/stg', issueIds })}::jsonb)`);
}

/** A release production serves: stamped shipped from main's deploy. */
async function shipped(version: string, at: string) {
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, finished_at, release_version, release_released_at, metadata)
    VALUES (${randomUUID()}, ${projectId}, 'system', 'completed', ${at}, ${at}, ${version}, ${at}, '{"source":"release-batch","issueIds":[]}'::jsonb)`);
}

const standing = (version: string, body: unknown, token = master) =>
  api(token, 'POST', `/api/projects/${projectId}/releases/${version}/standing`, body);

const waitOf = async (version: string) => {
  const r = await api(master, 'GET', `/api/projects/${projectId}/releases`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const rel = (
    r.body as unknown as {
      releases: Array<{
        version: string;
        state: string;
        attentionGroup: string;
        waitingOn: { rule: string };
      }>;
    }
  ).releases.find((x) => x.version === version);
  return rel as NonNullable<typeof rel>;
};
const codeOf = (body: unknown) =>
  (body as { error?: { refusals?: Array<{ code: string }>; code?: string } }).error?.refusals?.[0]
    ?.code ?? (body as { error?: { code?: string } }).error?.code;

describe('a landed release older than the shipped line (ISS-1768, ISS-1770, ISS-1703)', () => {
  beforeEach(async () => {
    await landed('0.2.0', '2026-10-27T10:00:00Z');
    await shipped('0.38.0', '2026-12-01T10:00:00Z');
  });

  it('waits on the master with no door, then reads done naming the later release once superseded', async () => {
    expect((await waitOf('0.2.0')).attentionGroup).toBe('waiting');
    expect((await releaseActsOwed(projectId)).map((a) => a.version)).toContain('0.2.0');

    const done = await standing('0.2.0', {
      decision: 'supersede',
      by: '0.38.0',
      why: 'its work shipped in 0.38.0',
    });
    expect(done.status, JSON.stringify(done.body)).toBe(201);

    const after = await waitOf('0.2.0');
    expect(after.attentionGroup).toBe('done');
    expect(after.waitingOn.rule).toContain('superseded by 0.38.0');
    expect((await releaseActsOwed(projectId)).map((a) => a.version)).not.toContain('0.2.0');
  });

  it('refuses by name a superseding release that is not later, not shipped, or unknown', async () => {
    await landed('0.40.0', '2026-12-05T10:00:00Z');
    const older = await standing('0.2.0', { decision: 'supersede', by: '0.2.0', why: 'itself' });
    expect([older.status, codeOf(older.body)]).toEqual([409, 'RELEASE_SUPERSEDE_NOT_OLDER']);
    const notShipped = await standing('0.2.0', {
      decision: 'supersede',
      by: '0.40.0',
      why: 'landed too',
    });
    expect([notShipped.status, codeOf(notShipped.body)]).toEqual([
      409,
      'RELEASE_SUPERSEDE_NOT_SHIPPED',
    ]);
    const unknown = await standing('0.2.0', { decision: 'supersede', by: '9.9.9', why: 'nobody' });
    expect(codeOf(unknown.body)).toBe('RELEASE_SUPERSEDE_NOT_SHIPPED');
    expect((await waitOf('0.2.0')).attentionGroup, 'nothing was written').toBe('waiting');
  });

  it('refuses a release that is not landed, a version nobody wears, and a second settlement', async () => {
    const shippedOne = await standing('0.38.0', {
      decision: 'live',
      why: 'x',
      evidence: 'curl /version says 0.38.0',
    });
    expect(codeOf(shippedOne.body)).toBe('RELEASE_STANDING_NOT_LANDED');
    const unknown = await standing('7.7.7', { decision: 'lift', why: 'x' });
    expect([unknown.status, codeOf(unknown.body)]).toEqual([404, 'RELEASE_STANDING_UNKNOWN']);
    expect(
      (
        await standing('0.2.0', {
          decision: 'live',
          why: 'served',
          evidence: 'curl /version says 0.2.0',
        })
      ).status,
    ).toBe(201);
    const again = await standing('0.2.0', { decision: 'supersede', by: '0.38.0', why: 'again' });
    expect(codeOf(again.body)).toBe('RELEASE_STANDING_SETTLED');
  });

  it('refuses a malformed body by name and writes nothing', async () => {
    const bad = await standing('0.2.0', { decision: 'close', why: 'x' });
    expect([bad.status, codeOf(bad.body)]).toEqual([400, 'RELEASE_STANDING_SHAPE']);
    expect((await waitOf('0.2.0')).attentionGroup).toBe('waiting');
  });
});

describe('a landed release a later shipped release serves (ISS-2279 c46)', () => {
  it.each([
    ['closed', 'shipped', 'done'],
    ['in_progress', 'landed', 'waiting'],
  ])('its issue %s: it reads %s, %s', async (status, state, group) => {
    const issue = await createTestIssue(projectId, ownerId, 1, {
      status,
      createdAt: new Date('2026-10-20T10:00:00Z'),
      mergedAt: new Date('2026-10-26T10:00:00Z'),
    });
    await landed('0.2.0', '2026-10-27T10:00:00Z', [issue.id]);
    await shipped('0.38.0', '2026-12-01T10:00:00Z');
    const read = await waitOf('0.2.0');
    expect(read).toMatchObject({ state, attentionGroup: group });
    if (state === 'shipped') expect(read.waitingOn.rule).toContain('serves it through 0.38.0');
  });
});

describe('production already live (ISS-1716)', () => {
  it('declares a landed release live, ending its wait on a promotion', async () => {
    await landed('0.2.0', '2026-10-27T10:00:00Z');
    const r = await standing('0.2.0', {
      decision: 'live',
      why: 'MR 5020 served since 10-27',
      evidence: 'curl /version answered 0.2.0',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const after = await waitOf('0.2.0');
    expect(after.attentionGroup).toBe('done');
    expect(after.waitingOn.rule).toContain('declared live in production');
  });

  it('refuses a live declaration where the project declares no production', async () => {
    await landed('0.2.0', '2026-10-27T10:00:00Z');
    await db.execute(
      sql`UPDATE project_config_documents SET document = jsonb_set(jsonb_set(document, '{environments}', '{}'::jsonb), '{release,approval,required}', 'true'::jsonb) WHERE project_id = ${projectId}`,
    );
    const r = await standing('0.2.0', {
      decision: 'live',
      why: 'x',
      evidence: 'curl /version says 0.2.0',
    });
    expect(codeOf(r.body)).toBe('RELEASE_LIVE_NO_PRODUCTION');
  });
});

describe('a hold on the act a release waits on (ISS-1318)', () => {
  beforeEach(() => landed('0.28.0', '2026-11-18T10:00:00Z'));

  it('leaves the owed line while it holds and returns when it is lifted; an unheld release stays', async () => {
    const hold = await standing('0.28.0', {
      decision: 'hold',
      why: 'ISS-246 ships first',
      until: '2099-01-01',
    });
    expect(hold.status, JSON.stringify(hold.body)).toBe(201);
    const held = await waitOf('0.28.0');
    expect(held.waitingOn.rule).toContain(
      'a decision holds it until 2099-01-01: ISS-246 ships first',
    );
    expect((await releaseActsOwed(projectId)).map((a) => a.version)).not.toContain('0.28.0');

    expect((await standing('0.28.0', { decision: 'lift', why: 'ISS-246 shipped' })).status).toBe(
      201,
    );
    expect((await releaseActsOwed(projectId)).map((a) => a.version)).toContain('0.28.0');
    const none = await standing('0.28.0', { decision: 'lift', why: 'again' });
    expect(codeOf(none.body)).toBe('RELEASE_HOLD_NONE');
  });

  it('FB-1661: a hold on a condition is read back with its act and words, so the master read can lapse it; a dated one is not', async () => {
    const condition = 'release/production moves from 63634c3f (owner merges merge request !351)';
    expect(
      (await standing('0.28.0', { decision: 'hold', why: 'owner merges', condition })).status,
    ).toBe(201);
    const [held] = await releaseActsHeld(projectId);
    expect(held).toMatchObject({ version: '0.28.0', condition });
    expect(held?.key).toMatch(/^standing\.act\./);
    await standing('0.28.0', { decision: 'hold', why: 'later', until: '2099-01-01' });
    expect(await releaseActsHeld(projectId)).toEqual([]);
  });

  it('refuses a hold with both or neither bound, a date already past, and a release that waits on nobody', async () => {
    const both = await standing('0.28.0', {
      decision: 'hold',
      why: 'x',
      until: '2099-01-01',
      condition: 'c',
    });
    expect(codeOf(both.body)).toBe('RELEASE_STANDING_SHAPE');
    const neither = await standing('0.28.0', { decision: 'hold', why: 'x' });
    expect(codeOf(neither.body)).toBe('RELEASE_STANDING_SHAPE');
    const past = await standing('0.28.0', { decision: 'hold', why: 'x', until: '2020-01-01' });
    expect(codeOf(past.body)).toBe('RELEASE_STANDING_SHAPE');
    await shipped('0.30.0', '2026-12-01T10:00:00Z');
    const nothing = await standing('0.30.0', { decision: 'hold', why: 'x', condition: 'c' });
    expect(codeOf(nothing.body)).toBe('RELEASE_HOLD_NOTHING_OWED');
  });
});

describe('an approval ask where none is owed (ISS-1537)', () => {
  const ask = (runId: string, token = master) =>
    api(token, 'POST', `/api/projects/${projectId}/release-batches/${runId}/approvals`, {
      evidence: { commit: SHA, reading: 'read on the staging build' },
    });

  async function openRun(version: string): Promise<string> {
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, release_version, metadata)
      VALUES (${id}, ${projectId}, 'system', 'running', now(), ${version}, '{"source":"release-batch","issueIds":[]}'::jsonb)`);
    return id;
  }

  it('tells the asker no approval is required, reads as waiting on the master, and is withdrawn by the asker only', async () => {
    const runId = await openRun('0.80.0');
    const asked = await ask(runId);
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    expect(String(asked.body.notice)).toContain('release approval is not required');
    const approvalId = String(asked.body.id);

    const rel = await waitOf('0.80.0');
    expect(rel.waitingOn.rule).toContain('the ask is optional');

    const stranger = await api(
      other,
      'POST',
      `/api/projects/${projectId}/release-batches/${runId}/approvals/${approvalId}/withdraw`,
      {},
    );
    expect([stranger.status, codeOf(stranger.body)]).toEqual([
      403,
      'RELEASE_APPROVAL_WITHDRAW_NOT_REQUESTER',
    ]);

    const out = await api(
      master,
      'POST',
      `/api/projects/${projectId}/release-batches/${runId}/approvals/${approvalId}/withdraw`,
      { reason: 'nothing requires it' },
    );
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    const left = (await db.execute(
      sql`SELECT count(*)::int AS n FROM release_approvals WHERE run_id = ${runId}`,
    )) as unknown as Array<{ n: number }>;
    expect(left[0]?.n).toBe(0);
    const kept = (await db.execute(
      sql`SELECT metadata -> 'approvalsWithdrawn' AS w FROM pipeline_runs WHERE id = ${runId}`,
    )) as unknown as Array<{ w: Array<{ approvalId: string; reason: string }> }>;
    expect(kept[0]?.w[0]).toMatchObject({ approvalId, reason: 'nothing requires it' });

    const again = await api(
      master,
      'POST',
      `/api/projects/${projectId}/release-batches/${runId}/approvals/${approvalId}/withdraw`,
      {},
    );
    expect(again.status).toBe(404);
  });

  it('refuses to withdraw a request already decided', async () => {
    const runId = await openRun('0.81.0');
    const approvalId = String((await ask(runId)).body.id);
    await db.execute(
      sql`UPDATE release_approvals SET decision = 'approved', decided_by_user = ${ownerId}, decided_at = now() WHERE id = ${approvalId}`,
    );
    const r = await api(
      master,
      'POST',
      `/api/projects/${projectId}/release-batches/${runId}/approvals/${approvalId}/withdraw`,
      {},
    );
    expect([r.status, codeOf(r.body)]).toEqual([422, 'RELEASE_APPROVAL_NOT_PENDING']);
  });
});

// ISS-2276 c8: a draft roster member that should not be there leaves the draft through the standing
// door, with its reason on the issue's record, and no later draft takes it back until it lands again.
describe('a draft member dropped at the standing door (ISS-2276 c8)', () => {
  const draftOf = async () => {
    const r = await api(master, 'GET', `/api/projects/${projectId}/releases`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rels = (
      r.body as unknown as {
        releases: Array<{
          version: string;
          state: string;
          contents: Array<{ issues: Array<{ id: string }> }>;
        }>;
      }
    ).releases;
    const draft = rels.find((x) => x.state === 'draft');
    return draft
      ? { version: draft.version, ids: draft.contents.flatMap((g) => g.issues.map((i) => i.id)) }
      : null;
  };

  it('takes the member off this draft and the next with its reason, refuses one not on it, and a new landing brings it back', async () => {
    const landedAt = new Date('2026-12-20T10:00:00Z');
    const stray = await createTestIssue(projectId, ownerId, 41, {
      status: 'awaiting_release',
      createdAt: landedAt,
      mergedAt: landedAt,
    });
    const kept = await createTestIssue(projectId, ownerId, 42, {
      status: 'awaiting_release',
      createdAt: landedAt,
      mergedAt: landedAt,
    });
    const before = await draftOf();
    expect(before?.ids.sort()).toEqual([stray.id, kept.id].sort());
    const version = (before as { version: string }).version;

    const outside = await standing(version, {
      decision: 'drop',
      issueIds: [randomUUID()],
      why: 'not ours',
    });
    expect(codeOf(outside.body)).toBe('RELEASE_DROP_NOT_ON_DRAFT');
    const noWhy = await standing(version, { decision: 'drop', issueIds: [stray.id] });
    expect(noWhy.status).toBe(400);

    const r = await standing(version, {
      decision: 'drop',
      issueIds: [stray.id],
      why: 'shipped by hand on 12-19; no build carries it',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((r.body as { dropped: Array<{ key: string }> }).dropped).toEqual([
      { issueId: stray.id, key: 'ISS-41' },
    ]);
    expect((await draftOf())?.ids).toEqual([kept.id]);
    const [row] = (await db.execute(sql`
      SELECT payload FROM activity_log WHERE issue_id = ${stray.id} AND action = 'release.draftDropped'`)) as unknown as {
      payload: { reason: string; version: string };
    }[];
    expect(row?.payload).toEqual({
      version,
      reason: 'shipped by hand on 12-19; no build carries it',
    });

    const third = await createTestIssue(projectId, ownerId, 43, {
      status: 'awaiting_release',
      createdAt: landedAt,
      mergedAt: new Date('2026-12-21T10:00:00Z'),
    });
    expect((await draftOf())?.ids.sort(), 'a joiner does not bring the dropped issue back').toEqual(
      [kept.id, third.id].sort(),
    );
    const next = (await draftOf()) as { version: string };
    await standing(next.version, { decision: 'drop', issueIds: [kept.id, third.id], why: 'later' });
    expect(await draftOf(), 'no draft takes a dropped issue back').toBeNull();

    await db.execute(
      sql`UPDATE issues SET merged_at = now() + interval '1 second' WHERE id = ${stray.id}`,
    );
    expect((await draftOf())?.ids, 'a new landing brings it back').toEqual([stray.id]);
  });
});
