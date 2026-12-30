/**
 * A close holds on a failing criterion and on what is pending, never on a live criterion nobody has
 * judged (ISS-1638, REQ-122 BC-13; it was ISS-1538's allow-list, planted from release 0.4.0-dev.905):
 *
 * - a release record over an issue whose criteria carry no verdict closes it, by a release and a
 *   direct close alike: such a criterion is a watch stored on the issue (`watches/`);
 * - a criterion whose newest verdict is a `fail` this round still holds the close, by a release and a
 *   direct close, and goes through once the holder moved it out in `unmet`; a fail a reopen after it
 *   voided holds nothing;
 * - a pending decision, an open question each hold the whole issue, whatever the criteria say.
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
    // written before the issue landed, as a criterion its landing claims is (ISS-2383)
    await rows(sql`
      INSERT INTO issue_criteria (issue_id, n, statement, position, created_at)
      VALUES (${id}, ${i + 1}, ${statement}, ${i}, now() - interval '1 hour')`);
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

const judged = (issueId: string, n: number, verdict: string) =>
  rows(sql`
    INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency, identity_kind, commit_sha)
    SELECT id, issue_id, ${verdict}, 'recorded on the build', 'agent', 'commit', ${SHA}
      FROM issue_criteria WHERE issue_id = ${issueId} AND n = ${n} AND retired_at IS NULL`);

const decide = async (id: string, text: string) =>
  ok(
    await call('owner', 'POST', `/api/issues/${id}/events`, {
      kind: 'decision',
      contract: 1,
      fields: [
        { key: 'decision', value: text },
        { key: 'why', value: 'the owner wants it seen live' },
        { key: 'until', value: 'the owner has looked at the live build' },
      ],
    }),
    201,
  );

let version = 40;
const next = () => {
  version += 1;
  return `0.${version}.0`;
};

/** The same fixture twice, one closed by a release and one directly: both must hold, naming `named`. */
async function holdsBoth(build: () => Promise<string>, named: string[]): Promise<void> {
  const direct = await build();
  const refused = await close(direct);
  expect(refused.status).toBe(422);
  const body = JSON.stringify(refused.json);
  for (const n of named) expect(body).toContain(n);
  expect(await statusOf(direct)).toBe('awaiting_release');
  const viaRelease = await build();
  const r = await recordRelease([viaRelease], next());
  expect(r.closed).toEqual([]);
  expect(r.failed.map((f) => f.id)).toEqual([viaRelease]);
  for (const n of named) expect(r.failed[0]?.reason).toContain(n);
  expect(await statusOf(viaRelease)).toBe('awaiting_release');
}

/** The same fixture twice: a release and a direct close both let it through. */
async function closesBoth(build: () => Promise<string>): Promise<void> {
  const direct = await build();
  const refused = await close(direct);
  expect(refused.status).toBe(200);
  expect(await statusOf(direct)).toBe('closed');
  const viaRelease = await build();
  expect((await recordRelease([viaRelease], next())).closed).toEqual([viaRelease]);
}

describe('a live criterion never holds a close (ISS-1638)', () => {
  it('a criterion with no verdict, classed or not, closes by a release and by a direct close', async () => {
    await closesBoth(() => landed(['orders list the store', 'orders sort by store']));
    await closesBoth(() => landed(['orders list the store'], 'unclassed'));
  });

  it('a skipped newest verdict is no hold either: the criterion is a watch', () =>
    closesBoth(async () => {
      const id = await landed(['orders list the store', 'orders sort by store']);
      await judged(id, 1, 'skipped');
      await judged(id, 2, 'skipped');
      return id;
    }));

  it('a code-property criterion closes in a release', async () => {
    const id = await landed(['the helper is shared'], 'code_property');
    expect((await recordRelease([id], next())).closed).toEqual([id]);
  });
});

describe('a close still holds on what fails or is pending (ISS-1638)', () => {
  it('a newest verdict of fail holds a release and a direct close, naming the criterion', () =>
    holdsBoth(async () => {
      const id = await landed(['orders list the store', 'orders sort by store']);
      await passed(id, 1);
      await judged(id, 2, 'fail');
      return id;
    }, ['criterion 2']));

  it('a newest verdict of short holds a release and a direct close, as a fail does (ISS-1742)', () =>
    holdsBoth(async () => {
      const id = await landed(['orders list the store', 'orders sort by store']);
      await passed(id, 1);
      await judged(id, 2, 'short');
      return id;
    }, ['criterion 2']));

  it('the holder moves a failing criterion out in `unmet` and the close goes through', async () => {
    const id = await landed(['orders list the store', 'orders sort by store']);
    await passed(id, 1);
    await judged(id, 2, 'fail');
    seq += 1;
    await rows(sql`
      INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id)
      VALUES (${randomUUID()}, ${projectId}, ${seq}, 'next batch', 'open', ${ownerId})`);
    const moved = await close(id, { unmet: [{ criterion: 2, to: { issue: `ISS-${seq}` } }] });
    expect(moved.status).toBe(200);
    expect(await statusOf(id)).toBe('closed');
  });

  it('a fail at or before the latest reopen is void: the issue closes', () =>
    closesBoth(async () => {
      const id = await landed(['orders list the store']);
      await judged(id, 1, 'fail');
      await reopened(id);
      await rows(sql`UPDATE issues SET merged_at = clock_timestamp() WHERE id = ${id}`);
      return id;
    }));

  it("an agent's decision with a pending until holds nothing (ISS-1682)", () =>
    closesBoth(async () => {
      const id = await landed(['orders list the store']);
      await passed(id, 1);
      await decide(id, 'hold the live run until the owner has looked');
      return id;
    }));

  it('an open question on the issue holds it though every criterion passed', () =>
    holdsBoth(async () => {
      const id = await landed(['orders list the store']);
      await passed(id, 1);
      await rows(sql`
        INSERT INTO agent_questions (id, project_id, issue_id, status, blocker_kind, steps)
        VALUES (${randomUUID()}, ${projectId}, ${id}, 'open', 'human', '[]'::jsonb)`);
      return id;
    }, ['pending on the whole issue']));
});
