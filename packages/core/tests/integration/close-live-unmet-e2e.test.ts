/**
 * No close passes over a live criterion nobody judged (ISS-1538, REQ-117 BC-2). Planted from release
 * 0.4.0-dev.905, which closed ISS-1534 with criteria 1 to 4 unmet. Under `qa: independent`:
 *
 * - a release record over such an issue leaves it at `awaiting_release`, named in the record's
 *   `failed` as CLOSE_LIVE_CRITERION_UNMET with the criterion and the way on, and the rest closes;
 * - a direct close refuses the same, and goes through once the criterion is moved out in `unmet`;
 * - a criterion whose newest verdict is `short` holds the close like none, by a release and by a direct
 *   close, and so does a verdict a reopen after it voided, whatever it said; the refusal advises the real verdict door;
 * - the release page names an issue its cut left at `awaiting_release`, with the refusal's code and reason;
 * - an owner's decision with a pending `until` holds the close for every unjudged criterion even
 *   when its text names none, a judged criterion does not, a code-property criterion owes no running
 *   build, and a criterion with no recorded class is read as live.
 *
 * @direct-test-of packages/core/src/issues/close-live-unmet.ts
 * @direct-test-of packages/core/src/issues/close-in-scope.ts
 * @direct-test-of packages/core/src/release-batch/release-held.ts
 * @direct-test-of packages/core/src/release-batch/refuse.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_POLICY } from '../../src/project-config/default-policy.js';
import { userToken } from '../helpers/api.js';
import {
  closeWorld,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const LIVE = {
  live: {
    tier: 'production' as const,
    deployment: { mode: 'external' as const, target: 'adminhub-deploy' },
  },
};
const SHA = 'cd34'.repeat(10);
const NOTE = JSON.stringify({
  section: 'Changed',
  title: 'Orders list the store',
  userFacing: 'Orders now list the store they came from.',
});

let projectId = '';
let ownerId = '';
let call: (who: string, method: string, path: string, body?: unknown) => Promise<Reply>;

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (
    await createTestProject(ownerId, { policy: { ...DEFAULT_POLICY, qa: 'independent' } })
  ).id;
  await seedProjectDocument(projectId, ownerId, { environments: LIVE, defaultBranch: 'main' });
  call = requester(app, { owner: await userToken(ownerId) });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

let seq = 450;
async function landed(
  criteria: string[],
  klass: 'observable' | 'code_property' | 'unclassed' = 'observable',
): Promise<string> {
  seq += 1;
  const id = randomUUID();
  await rows(sql`
    INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id, merged_at, merged_commit_sha, release_notes)
    VALUES (${id}, ${projectId}, ${seq}, ${`work ${seq}`}, 'awaiting_release', ${ownerId}, now(), ${SHA}, ${NOTE}::jsonb)`);
  for (const [i, statement] of criteria.entries()) {
    await rows(sql`
      INSERT INTO issue_criteria (issue_id, n, statement, position)
      VALUES (${id}, ${i + 1}, ${statement}, ${i})`);
  }
  if (klass === 'unclassed') return id;
  await rows(sql`
    INSERT INTO issue_designs (issue_id, project_id, revision, modules, contracts, recorded_by)
    VALUES (${id}, ${projectId}, 1, '{}', '{}', ${ownerId})`);
  await rows(sql`
    INSERT INTO issue_design_criteria (criterion_id, issue_id, criterion_class, proof)
    SELECT id, issue_id, ${klass}, 'seen on the running build' FROM issue_criteria WHERE issue_id = ${id}`);
  return id;
}

async function passed(issueId: string, n: number): Promise<void> {
  await rows(sql`
    INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency, identity_kind, commit_sha)
    SELECT id, issue_id, 'pass', 'pass on the build', 'agent', 'commit', ${SHA}
      FROM issue_criteria WHERE issue_id = ${issueId} AND n = ${n} AND retired_at IS NULL`);
}

async function judgedShort(issueId: string, n: number): Promise<void> {
  await rows(sql`
    INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency, identity_kind, commit_sha)
    SELECT id, issue_id, 'short', 'short of the criterion', 'agent', 'commit', ${SHA}
      FROM issue_criteria WHERE issue_id = ${issueId} AND n = ${n} AND retired_at IS NULL`);
}

const reopened = (id: string) =>
  rows(sql`
    INSERT INTO kernel_transitions (entity, entity_id, from_status, to_status, actor_type, actor_agency, source, created_at)
    VALUES ('issue', ${id}, 'awaiting_release', 'reopen', 'system', 'agent', 'fixture', clock_timestamp())`);

const statusOf = async (id: string) =>
  (await rows<{ status: string }>(sql`SELECT status FROM issues WHERE id = ${id}`))[0]?.status;

const close = (id: string, extra: object = {}) =>
  call('owner', 'POST', `/api/issues/${id}/transition`, { toStatus: 'closed', ...extra });

const recordRelease = async (issueIds: string[], version: string) =>
  ok(
    await call('owner', 'POST', `/api/projects/${projectId}/release-records`, {
      issueIds,
      version,
      account: `${version} deployed by its own pipeline; read live at /health.`,
    }),
    201,
  ) as { closed: string[]; failed: Array<{ id: string; reason: string }> };

describe('no close passes over a live criterion nobody judged (ISS-1538)', () => {
  it('a release leaves it at awaiting_release, names it, and closes the rest of the batch', async () => {
    const unjudged = await landed(['orders list the store', 'orders sort by store']);
    await passed(unjudged, 1);
    const met = await landed(['stores list their orders']);
    await passed(met, 1);

    const r = await recordRelease([unjudged, met], '0.41.0');

    expect(r.closed).toEqual([met]);
    expect(r.failed.map((f) => f.id)).toEqual([unjudged]);
    expect(r.failed[0]?.reason).toContain('criterion 2');
    expect(r.failed[0]?.reason).toContain('`unmet`');
    expect(await statusOf(unjudged)).toBe('awaiting_release');
    expect(await statusOf(met)).toBe('closed');
  });

  it('a direct close is refused by name, and goes through once the criterion is moved out', async () => {
    const id = await landed(['orders list the store', 'orders sort by store']);
    await passed(id, 1);

    const refused = await close(id);
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.json)).toContain('CLOSE_LIVE_CRITERION_UNMET');
    expect(JSON.stringify(refused.json)).toContain('criterion 2');
    expect(await statusOf(id)).toBe('awaiting_release');

    const moved = await close(id, { unmet: [{ criterion: 2, to: 'requirement' }] });
    expect(JSON.stringify(moved.json)).not.toContain('CLOSE_LIVE_CRITERION_UNMET');
  });

  it('a pending decision naming a criterion holds the close while it has no verdict', async () => {
    const id = await landed(['orders list the store']);
    ok(
      await call('owner', 'POST', `/api/issues/${id}/events`, {
        kind: 'decision',
        contract: 1,
        fields: [
          { key: 'decision', value: 'hold criterion 1 for a run on the live build' },
          { key: 'why', value: 'the owner wants it seen live' },
          { key: 'until', value: 'criterion 1 is judged on the running build' },
        ],
      }),
      201,
    );
    const refused = await close(id);
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.json)).toContain('CLOSE_LIVE_CRITERION_UNMET');
    expect(JSON.stringify(refused.json)).toContain('pending');
  });

  it('a code-property criterion owes no running build, so its close is not held', async () => {
    const id = await landed(['the helper is shared'], 'code_property');
    const r = await recordRelease([id], '0.42.0');
    expect(r.closed).toEqual([id]);
  });

  it('a criterion with no recorded class and no verdict is live: a release and a direct close hold it', async () => {
    const id = await landed(['orders list the store'], 'unclassed');
    const refused = await close(id);
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.json)).toContain('CLOSE_LIVE_CRITERION_UNMET');
    const r = await recordRelease([id], '0.43.0');
    expect(r.closed).toEqual([]);
    expect(r.failed.map((f) => f.id)).toEqual([id]);
    expect(await statusOf(id)).toBe('awaiting_release');
  });

  it('a pending decision naming no criterion holds every unjudged one, by release and by direct close', async () => {
    const hold = async (id: string) =>
      ok(
        await call('owner', 'POST', `/api/issues/${id}/events`, {
          kind: 'decision',
          contract: 1,
          fields: [
            { key: 'decision', value: 'hold the live run until the owner has looked' },
            { key: 'why', value: 'the owner wants it seen live' },
            { key: 'until', value: 'the owner has looked at the live build' },
          ],
        }),
        201,
      );
    const direct = await landed(['orders list the store', 'orders sort by store']);
    await passed(direct, 1);
    await hold(direct);
    const refused = await close(direct);
    expect(refused.status).toBe(422);
    expect(JSON.stringify(refused.json)).toContain('CLOSE_LIVE_CRITERION_UNMET');
    expect(JSON.stringify(refused.json)).toContain('criterion 2');
    expect(JSON.stringify(refused.json)).toContain('pending');

    const byRelease = await landed(['stores list their orders'], 'unclassed');
    await hold(byRelease);
    const r = await recordRelease([byRelease], '0.44.0');
    expect(r.closed).toEqual([]);
    expect(r.failed[0]?.reason).toContain('pending');
    expect(await statusOf(byRelease)).toBe('awaiting_release');
  });

  it('a short newest verdict holds a release and a direct close, names the real verdict door, and the page names the held issue', async () => {
    const short = await landed(['orders list the store', 'orders sort by store']);
    await passed(short, 1);
    await judgedShort(short, 2);
    const direct = await landed(['stores list their orders']);
    await judgedShort(direct, 1);

    const refused = await close(direct);
    expect(refused.status).toBe(422);
    const text = JSON.stringify(refused.json);
    expect(text).toContain('CLOSE_LIVE_CRITERION_UNMET');
    expect(text).toContain('`short`');
    expect(text).toContain(`/api/issues/${direct}/verdicts`);
    expect(text).not.toContain('/criteria/<n>/verdicts');

    const r = await recordRelease([short], '0.45.0');
    expect(r.closed).toEqual([]);
    expect(r.failed.map((f) => f.id)).toEqual([short]);
    expect(await statusOf(short)).toBe('awaiting_release');

    const page = ok(await call('owner', 'GET', `/api/projects/${projectId}/releases/0.45.0`));
    const held = page.release.held as Array<{ title: string; code: string; reason: string }>;
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({
      title: expect.stringContaining('work'),
      code: 'CLOSE_LIVE_CRITERION_UNMET',
    });
    expect(held[0]?.reason).toContain('criterion 2');
  });

  it('a skipped judged after the last reopen is met, a short before it is not', async () => {
    const id = await landed(['orders list the store', 'orders sort by store']);
    await judgedShort(id, 1);
    await reopened(id);
    await rows(sql`
      INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency, identity_kind, commit_sha)
      SELECT id, issue_id, 'skipped', 'not applicable here', 'agent', 'commit', ${SHA}
        FROM issue_criteria WHERE issue_id = ${id} AND n = 2 AND retired_at IS NULL`);

    const r = await recordRelease([id], '0.46.0');
    expect(r.closed).toEqual([]);
    expect(r.failed[0]?.reason).toContain('criterion 1');
    expect(r.failed[0]?.reason).not.toContain('criterion 2');
  });

  it('a verdict a reopen voided is no verdict: pass, short and fail all hold a release and a direct close under a pending decision, and fresh post-reopen verdicts close it', async () => {
    const id = await landed(['orders list the store', 'orders sort by store', 'it pages']);
    await passed(id, 1);
    await judgedShort(id, 2);
    await rows(sql`
      INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency, identity_kind, commit_sha)
      SELECT id, issue_id, 'fail', 'fails on the build', 'agent', 'commit', ${SHA}
        FROM issue_criteria WHERE issue_id = ${id} AND n = 3 AND retired_at IS NULL`);
    await reopened(id);
    ok(
      await call('owner', 'POST', `/api/issues/${id}/events`, {
        kind: 'decision',
        contract: 1,
        fields: [
          { key: 'decision', value: 'hold the close until the rebuilt fix is judged' },
          { key: 'why', value: 'the verdicts on the rejected build no longer stand' },
          { key: 'until', value: 'the owner has looked at the live build' },
        ],
      }),
      201,
    );

    const refused = await close(id);
    expect(refused.status).toBe(422);
    const body = JSON.stringify(refused.json);
    expect(body).toContain('CLOSE_LIVE_CRITERION_UNMET');
    for (const n of [1, 2, 3]) expect(body).toContain(`criterion ${n}`);
    const r = await recordRelease([id], '0.47.0');
    expect(r.closed).toEqual([]);
    expect(r.failed.map((f) => f.id)).toEqual([id]);
    for (const n of [1, 2, 3]) expect(r.failed[0]?.reason).toContain(`criterion ${n}`);
    expect(await statusOf(id)).toBe('awaiting_release');

    for (const n of [1, 2, 3]) await passed(id, n);
    const closed = await recordRelease([id], '0.48.0');
    expect(closed.closed).toEqual([id]);
    expect(await statusOf(id)).toBe('closed');
  });

  it('an issue never reopened with a standing pass closes as before', async () => {
    const id = await landed(['orders list the store']);
    await passed(id, 1);
    const r = await recordRelease([id], '0.49.0');
    expect(r.closed).toEqual([id]);
  });
});
