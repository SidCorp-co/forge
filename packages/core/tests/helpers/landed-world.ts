/**
 * A project of release mode `none` for the landing tests (`release-batch/landed-build.ts`): its
 * document declares `release/stg` and no production environment, and its ancestry is answered by a
 * planted reader from adminhub-api's real `release/stg` history, standing in for the box that reads
 * the bare repository. Each test file mocks `ancestry-source.js:ancestrySourceFor` onto `reader`.
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { db } from '../../src/db/client.js';
import { replaceCriteria } from '../../src/issues/criteria/service.js';
import { api, userToken } from './api.js';
import {
  addProjectMember,
  classAsCodeProperty,
  createTestProject,
  createTestUser,
  seedIssueStatus,
  truncateAll,
} from './factories.js';
import { seedProjectDocument } from './release-world.js';

export { ASIDE, C1, D9, F4, LATER, reader } from './landed-history.js';

export const BRANCH = 'release/stg';
const NOTE = { section: 'Skip', userFacing: '-' };
const ACCOUNT = 'Merged into release/stg and judged on the box at that head by QA.';

/** The project, its admin and the admin's token, seeded fresh by `seedLandedWorld`. */
export const world = { projectId: '', ownerId: '', token: '' };

/**
 * Seeds the world; `verdictsRequired: false` is adminhub-api's and catalog's own delivery policy, and
 * `approvalRequired: true` their release rule since 2026-10-26: the owner reviews production.
 */
export async function seedLandedWorld(
  opts: { verdictsRequired?: boolean; approvalRequired?: boolean } = {},
): Promise<void> {
  await truncateAll();
  world.ownerId = (await createTestUser({ verified: true })).id;
  world.projectId = (await createTestProject(world.ownerId)).id;
  await addProjectMember(world.projectId, world.ownerId, 'admin');
  world.token = await userToken(world.ownerId);
  await seedProjectDocument(world.projectId, world.ownerId, {
    environments: {},
    defaultBranch: BRANCH,
    extra: {
      ...(opts.verdictsRequired === undefined
        ? {}
        : { delivery: { verdictsRequired: opts.verdictsRequired } }),
      ...(opts.approvalRequired === undefined
        ? {}
        : { release: { approval: { required: opts.approvalRequired }, changeRequests: false } }),
    },
  });
}

export async function ok(r: Promise<{ status: number; body: Record<string, unknown> }>) {
  const res = await r;
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
}

/**
 * An issue with three criteria, its merge marked on `release/stg` naming `commit` (or none) and every
 * criterion as the landing's (ISS-2383); `mark` replaces the mark's body past `target`.
 */
export async function landedIssue(
  seq: number,
  commit: string | null,
  statements: readonly string[] = [
    'One command builds the local test databases',
    'Two worktrees never share a database',
    'An unsafe host is refused before any change',
  ],
  mark?: Record<string, unknown>,
): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id, release_notes)
    VALUES (${id}, ${world.projectId}, ${seq}, ${`issue ${seq}`}, 'in_progress', ${world.ownerId},
            ${JSON.stringify(NOTE)}::jsonb)
  `);
  await replaceCriteria(
    id,
    statements.map((statement, i) => ({ n: i + 1, statement })),
  );
  await ok(
    api(world.token, 'POST', `/api/issues/${id}/merge`, {
      target: BRANCH,
      ...(mark ?? {
        ...(commit ? { commit } : {}),
        ...(statements.length > 0 ? { criteria: statements.map((_, i) => i + 1) } : {}),
      }),
    }),
  );
  await seedIssueStatus(id, 'awaiting_release');
  return id;
}

/** QA's verdict on criterion `n`, at `commit`. */
export async function verdict(issueId: string, n: number, word: 'pass' | 'fail', commit: string) {
  const [criterion] = (await db.execute(sql`
    SELECT id FROM issue_criteria WHERE issue_id = ${issueId} AND n = ${n} AND retired_at IS NULL
  `)) as unknown as Array<{ id: string }>;
  await db.execute(sql`
    INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, identity_kind, commit_sha,
                                    author_user_id, author_agency, judge)
    VALUES (${criterion?.id}, ${issueId}, ${word}, ${`${word} on the box at ${commit}`}, 'commit',
            ${commit}, ${world.ownerId}, 'agent', 'qa')
  `);
}

export async function judgedAll(issueId: string, commit: string) {
  for (const n of [1, 2, 3]) await verdict(issueId, n, 'pass', commit);
}

export const record = (issueIds: string[], commit: string, extra: Record<string, unknown> = {}) =>
  shipUnjudged(issueIds, () =>
    api(world.token, 'POST', `/api/projects/${world.projectId}/release-records`, {
      issueIds,
      commit,
      account: ACCOUNT,
      ...extra,
    }),
  );

/** The record's readings, as the ledger keeps them and `GET …/release-records/:runId` answers. */
export const readingsOf = (body: Record<string, unknown>) => (body.readings ?? []) as string[];

export async function statusOf(issueId: string): Promise<string> {
  const [row] = (await db.execute(
    sql`SELECT status FROM issues WHERE id = ${issueId}`,
  )) as unknown as Array<{ status: string }>;
  return row?.status ?? 'absent';
}

type Refused = { code?: string; error?: { refusals?: Array<{ code: string; detail: string }> } };
export const refusalsOf = (body: unknown) =>
  (body as Refused).error?.refusals ?? [{ code: (body as Refused).code ?? '', detail: '' }];

/**
 * A landing Forge recorded at `commit` on BRANCH after every issue landed so far: another issue's
 * merge mark, which is what says a later build holds an earlier landing (`recorded-holding.ts`).
 */
export async function laterLanding(commit: string, seq = 900): Promise<void> {
  await db.execute(sql`
    INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id, merged_at,
                        merged_commit_sha, merged_target)
    VALUES (${randomUUID()}, ${world.projectId}, ${seq}, ${`issue ${seq}`}, 'closed', ${world.ownerId},
            now() + interval '1 minute', ${commit}, ${BRANCH})
  `);
}

/**
 * Runs `ship` (a release record over `issueIds`) with every live criterion of them classed
 * `code_property`, then puts each class back as it was (none, or what the test designed): a release
 * closes no issue over a live criterion no verdict stands on (ISS-1549), so a test that reads the
 * shipped-and-open state seeds it here.
 */
export async function shipUnjudged<T>(
  issueIds: readonly string[],
  ship: () => Promise<T>,
): Promise<T> {
  const kept: Array<{ id: string; designed: boolean; classes: Array<Record<string, unknown>> }> =
    [];
  for (const id of issueIds) {
    const designs = (await db.execute(
      sql`SELECT 1 AS x FROM issue_designs WHERE issue_id = ${id}`,
    )) as unknown as unknown[];
    const classes = (await db.execute(
      sql`SELECT criterion_id, issue_id, criterion_class, pattern, proof FROM issue_design_criteria WHERE issue_id = ${id}`,
    )) as unknown as Array<Record<string, unknown>>;
    kept.push({ id, designed: designs.length > 0, classes });
    await db.execute(sql`DELETE FROM issue_design_criteria WHERE issue_id = ${id}`);
    await classAsCodeProperty(world.projectId, world.ownerId, id);
  }
  const done = await ship();
  for (const { id, designed, classes } of kept) {
    await db.execute(sql`DELETE FROM issue_design_criteria WHERE issue_id = ${id}`);
    if (!designed) await db.execute(sql`DELETE FROM issue_designs WHERE issue_id = ${id}`);
    for (const c of classes)
      await db.execute(sql`
        INSERT INTO issue_design_criteria (criterion_id, issue_id, criterion_class, pattern, proof)
        VALUES (${c.criterion_id as string}, ${c.issue_id as string}, ${c.criterion_class as string},
                ${(c.pattern as string | null) ?? null}, ${c.proof as string})`);
  }
  return done;
}

/**
 * A landed issue whose criteria are `code_property`: a release closes it, where a live criterion
 * with no verdict is held at `awaiting_release` (ISS-1549). For tests whose subject is the release.
 */
export async function closableIssue(...args: Parameters<typeof landedIssue>): Promise<string> {
  const id = await landedIssue(...args);
  await classAsCodeProperty(world.projectId, world.ownerId, id);
  return id;
}
