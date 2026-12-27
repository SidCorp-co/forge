// @direct-test-of packages/core/src/issues/release-evidence.ts
// @direct-test-of packages/core/src/issues/waiting-roster.ts
// @direct-test-of packages/core/src/release-batch/promotion-standing.ts

import { randomUUID } from 'node:crypto';
import { and, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { issues } from '../../src/db/schema.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { createTestUser } from '../helpers/factories.js';
import { seedAtScale } from '../helpers/scale-world.js';

const PROMOTION_BUFFERS_CEILING = 5_000;
// read once a closed issue it touched 10,935 buffers; once a read, 3,286
const ROSTER_BUFFERS_CEILING = 5_000;

type Sent = { text: string; params: unknown[] };
type Client = {
  unsafe: ((text: string, params?: unknown[]) => PromiseLike<unknown>) & {
    call: (...a: unknown[]) => PromiseLike<unknown>;
  };
};
const client = () => (db as unknown as { $client: Client }).$client;

async function sentBy(read: () => Promise<unknown>): Promise<Sent[]> {
  const c = client();
  const unsafe = c.unsafe;
  const sent: Sent[] = [];
  c.unsafe = ((text: string, params?: unknown[]) => {
    sent.push({ text, params: params ?? [] });
    return unsafe.call(c, text, params);
  }) as Client['unsafe'];
  try {
    await read();
  } finally {
    c.unsafe = unsafe;
  }
  return sent;
}

type PlanNode = { 'Index Name'?: string; Plans?: PlanNode[] } & Record<string, unknown>;
const indexesOf = (n: PlanNode): string[] => [
  ...(n['Index Name'] ? [n['Index Name']] : []),
  ...(n.Plans ?? []).flatMap(indexesOf),
];

let projectId: string;

beforeAll(async () => {
  testEnv();
  const owner = (await createTestUser({ verified: true })).id;
  const scale = {
    requirements: 10,
    criteriaPerRequirement: 3,
    issues: 600,
    criteriaPerIssue: 2,
    verdictsPerCriterion: 1,
    feedback: 0,
    activityPerIssue: 2,
  };
  projectId = await seedAtScale(owner, { ...scale, releases: 300 });
  await seedAtScale(owner, { ...scale, issues: 3000, releases: 300 });
  const connectionId = randomUUID();
  const bindingId = randomUUID();
  await db.execute(sql`
    INSERT INTO integration_connections (id, owner_type, owner_id, provider, active)
    VALUES (${connectionId}, 'user', ${owner}, 'gitlab', true)`);
  await db.execute(sql`
    INSERT INTO integration_bindings (id, connection_id, project_id, provider, role, active, config)
    VALUES (${bindingId}, ${connectionId}, ${projectId}, 'gitlab', 'source', true, '{}'::jsonb)`);
  await db.execute(sql`
    INSERT INTO repo_pull_requests (project_id, binding_id, host, number, repo_full_name, title, state,
                                    head_ref, head_sha, base_ref, base_sha, merged_at, merge_commit_sha)
    SELECT ${projectId}, ${bindingId}, 'gitlab', g, 'acme/app', 'request ' || g,
           CASE WHEN g % 40 = 0 THEN 'open' ELSE 'merged' END,
           CASE WHEN g <= 300 THEN 'dev' ELSE 'feat/' || g END, md5(g::text) || 'abcdef01',
           CASE WHEN g <= 300 THEN 'main' ELSE 'dev' END, md5('b' || g) || 'abcdef01',
           CASE WHEN g % 40 = 0 THEN NULL ELSE now() - make_interval(hours => g) END,
           CASE WHEN g % 40 = 0 THEN NULL ELSE md5('m' || g) || 'abcdef01' END
      FROM generate_series(1, 1500) g`);
  await db.execute(sql`ALTER TABLE kernel_transitions DISABLE TRIGGER USER`);
  await db.execute(sql`UPDATE kernel_transitions SET machine_version = 999
    WHERE entity = 'issue' AND to_status = 'closed'`);
  await db.execute(sql`ALTER TABLE kernel_transitions ENABLE TRIGGER USER`);
  await db.execute(sql`ANALYZE`);
}, 600_000);

afterAll(closeWorld);

describe('the reads of what a shipped release holds and of a promotion', () => {
  it("asks whether a shipped release holds an issue through the roster's index, in the plan a prepared statement keeps", async () => {
    const { waitingForReleaseSql } = await import('../../src/issues/index.js');
    const sent = await sentBy(async () =>
      db
        .select({ id: issues.id })
        .from(issues)
        .where(and(inArray(issues.projectId, [projectId]), waitingForReleaseSql(sql`${issues}`))),
    );
    const roster = sent.filter((s) => s.text.includes('release_roster'));
    expect(roster, 'the roster read sent no statement over release rosters').toHaveLength(1);
    const rows = (await (
      client().unsafe(`EXPLAIN (GENERIC_PLAN, FORMAT JSON) ${roster[0]?.text}`) as unknown as {
        simple: () => Promise<{ 'QUERY PLAN': { Plan: PlanNode }[] }[]>;
      }
    ).simple()) as { 'QUERY PLAN': { Plan: PlanNode }[] }[];
    const plan = rows[0]?.['QUERY PLAN'][0]?.Plan as PlanNode;
    expect(
      indexesOf(plan),
      'each closed issue read every shipped release of its project: no plan node uses the roster index',
    ).toContain('pipeline_runs_roster_issue_ids_idx');
  }, 120_000);

  it('reads the rosters once for every closed issue a project waits on, never once a row', async () => {
    const { waitingIssueIds } = await import('../../src/issues/waiting-roster.js');
    let waiting: string[] = [];
    const sent = await sentBy(async () => {
      waiting = await waitingIssueIds(projectId);
    });
    let buffers = 0;
    for (const s of sent.filter((s) => s.text.includes('release_roster'))) {
      const [row] = (await client().unsafe(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${s.text}`,
        s.params,
      )) as { 'QUERY PLAN': { Plan: Record<string, number> }[] }[];
      const top = row?.['QUERY PLAN'][0]?.Plan ?? {};
      buffers += (top['Shared Hit Blocks'] ?? 0) + (top['Shared Read Blocks'] ?? 0);
    }
    expect(waiting.length, 'the seed held nothing waiting for a release').toBeGreaterThan(0);
    expect(
      buffers,
      `the release rosters were read in ${buffers} buffers: once a closed issue, not once a read`,
    ).toBeLessThanOrEqual(ROSTER_BUFFERS_CEILING);
  }, 120_000);

  it("reads a promotion's requests over this project's runs once, not every project's runs once a request", async () => {
    const { requestsAcross } = await import('../../src/release-batch/promotion-standing.js');
    let found: Awaited<ReturnType<typeof requestsAcross>> = [];
    const sent = await sentBy(async () => {
      found = await requestsAcross(projectId, { from: 'dev', to: 'main' } as never);
    });
    const asks = sent.filter((s) => s.text.includes('from "repo_pull_requests"'));
    expect(asks).toHaveLength(1);
    expect(found.length, 'the seed held no open or unshipped promotion').toBeGreaterThan(0);
    const [row] = (await client().unsafe(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${asks[0]?.text}`,
      asks[0]?.params,
    )) as { 'QUERY PLAN': { Plan: Record<string, number> }[] }[];
    const top = row?.['QUERY PLAN'][0]?.Plan ?? {};
    const buffers = (top['Shared Hit Blocks'] ?? 0) + (top['Shared Read Blocks'] ?? 0);
    expect(
      buffers,
      `the promotion read touched ${buffers} buffers: it read other projects' runs, or the project's runs once a request`,
    ).toBeLessThanOrEqual(PROMOTION_BUFFERS_CEILING);
  }, 120_000);
});
