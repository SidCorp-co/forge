// ISS-2304: a forecast's anchor read the whole activity log once a project.
// @direct-test-of packages/core/src/forecast/facts.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { createTestUser } from '../helpers/factories.js';
import { seedAtScale } from '../helpers/scale-world.js';

const PROJECTS = 4;
const ids: string[] = [];

type PlanNode = { 'Node Type': string; 'Relation Name'?: string; Plans?: PlanNode[] };
const nodes = (n: PlanNode): PlanNode[] => [n, ...(n.Plans ?? []).flatMap(nodes)];

beforeAll(async () => {
  testEnv();
  const owner = (await createTestUser({ verified: true })).id;
  for (let p = 0; p < PROJECTS; p++)
    ids.push(
      await seedAtScale(owner, {
        requirements: 4,
        criteriaPerRequirement: 2,
        issues: 500,
        criteriaPerIssue: 1,
        verdictsPerCriterion: 1,
        releases: 10,
        feedback: 0,
        activityPerIssue: 20,
      }),
    );
  await db.execute(sql`ANALYZE`);
}, 600_000);

afterAll(closeWorld);

describe("a forecast's anchor", () => {
  it('is the newest move, filing or edge of the project, without reading the whole activity log', async () => {
    const newest = ids[1] as string;
    await db.execute(sql`
      INSERT INTO activity_log (issue_id, actor_type, actor_agency, actor_id, action, payload, created_at)
      SELECT i.id, 'user', 'human', i.created_by_id, 'issue.statusChanged', '{"from":"open","to":"on_hold"}'::jsonb, now() + interval '30 days'
        FROM issues i WHERE i.project_id = ${newest} AND i.iss_seq = 7`);
    const { readAnchor } = await import('../../src/forecast/facts.js');
    const client = (db as unknown as { $client: { unsafe: (...a: unknown[]) => unknown } }).$client;
    const unsafe = client.unsafe;
    const sent: unknown[][] = [];
    client.unsafe = (...args: unknown[]) => {
      sent.push(args);
      return unsafe(...args);
    };
    let anchor: Awaited<ReturnType<typeof readAnchor>>;
    try {
      anchor = await readAnchor(newest, new Date(Date.now() + 31 * 86_400_000));
    } finally {
      client.unsafe = unsafe;
    }
    expect(anchor.event).toMatchObject({
      key: 'forecast.event.transition',
      vars: { status: 'on_hold' },
    });
    const read = sent.find((a) => String(a[0]).includes('activity_log'));
    const [row] = (await (unsafe(
      `EXPLAIN (ANALYZE, FORMAT JSON) ${read?.[0]}`,
      read?.[1],
    ) as PromiseLike<unknown>)) as { 'QUERY PLAN': { Plan: PlanNode }[] }[];
    const scans = nodes(row?.['QUERY PLAN'][0]?.Plan as PlanNode).filter(
      (n) => n['Relation Name'] === 'activity_log',
    );
    expect(scans.length).toBeGreaterThan(0);
    expect(scans.map((n) => n['Node Type'])).not.toContain('Seq Scan');
  }, 120_000);
});
