// ISS-2304 r11: a design's health reads the newest verdict proving each criterion step it traces
// (`workflows/health-inputs.ts:criteriaOf`), statement 439d7068 on forge-dev's attention header at 3.0
// to 3.4 s. With no index on `issue_criteria.requirement_criterion_id` its subquery read every issue
// criterion once per traced step. Held to the buffers its plan touches over a project of forge's kind.
// @direct-test-of packages/core/src/workflows/health-inputs.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { createTestUser } from '../helpers/factories.js';
import { seedAtScale } from '../helpers/scale-world.js';

/**
 * Measured on this seed (640 traced steps of 320 criteria, 18,000 issue criteria): 192,335 buffers
 * and 1,023 ms on the code before r11, the subquery reading every issue criterion once a step;
 * 94,581 read once a criterion with no index; 15,661 and 17 ms once a criterion through the index.
 */
const BUFFERS_CEILING = 25_000;

let workflowIds: string[];

beforeAll(async () => {
  testEnv();
  const owner = (await createTestUser({ verified: true })).id;
  const projectId = await seedAtScale(owner, {
    requirements: 40,
    criteriaPerRequirement: 8,
    issues: 600,
    criteriaPerIssue: 5,
    verdictsPerCriterion: 2,
    releases: 0,
    feedback: 0,
    activityPerIssue: 0,
    live: true,
  });
  // the issue criteria of the rest of a person's projects, which a read of every one would scan too
  await seedAtScale(owner, {
    requirements: 10,
    criteriaPerRequirement: 5,
    issues: 3000,
    criteriaPerIssue: 5,
    verdictsPerCriterion: 1,
    releases: 0,
    feedback: 0,
    activityPerIssue: 0,
  });
  // every criterion of a linked requirement traced to the design's first two steps, as forge's are
  await db.execute(sql`
    INSERT INTO requirement_criterion_steps (project_id, requirement_id, code, workflow_id, step_id, created_by)
    SELECT ${projectId}, c.requirement_id, c.code, w.id, w.document->'steps'->k->>'id', ${owner}
      FROM requirement_workflows rw
      JOIN project_workflows w ON w.id = rw.workflow_id AND w.project_id = ${projectId}
      JOIN requirement_criteria c ON c.requirement_id = rw.requirement_id AND c.retired_revision IS NULL
      CROSS JOIN generate_series(0, 1) k
     WHERE w.document->'steps'->k->>'id' IS NOT NULL`);
  await db.execute(sql`ANALYZE issue_criteria`);
  await db.execute(sql`ANALYZE requirement_criterion_steps`);
  workflowIds = (
    (await db.execute(
      sql`SELECT id FROM project_workflows WHERE project_id = ${projectId} ORDER BY flow`,
    )) as unknown as { id: string }[]
  ).map((r) => r.id);
}, 300_000);

afterAll(closeWorld);

type Unsafe = (text: string, params?: unknown[]) => PromiseLike<unknown>;

describe("a design's traced criteria, as its health reads them", () => {
  it('finds the issue criteria proving each traced criterion through their index, not by reading every issue criterion once a step', async () => {
    const { criteriaOf } = await import('../../src/workflows/health-inputs.js');
    const client = (db as unknown as { $client: { unsafe: Unsafe } }).$client;
    const unsafe = client.unsafe;
    const sent: { text: string; params: unknown[] }[] = [];
    client.unsafe = ((text: string, params?: unknown[]) => {
      sent.push({ text, params: params ?? [] });
      return unsafe.call(client, text, params);
    }) as Unsafe;
    let read: Awaited<ReturnType<typeof criteriaOf>>;
    try {
      read = await criteriaOf(workflowIds);
    } finally {
      client.unsafe = unsafe;
    }
    const asks = sent.filter((s) => s.text.includes('FROM requirement_criterion_steps s'));
    expect(asks, 'the read sent no statement for the traced criteria').toHaveLength(1);
    const [row] = (await (
      db as unknown as {
        $client: { unsafe: (t: string, p?: unknown[]) => Promise<{ 'QUERY PLAN': unknown }[]> };
      }
    ).$client.unsafe(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${asks[0]?.text}`,
      asks[0]?.params,
    )) as { 'QUERY PLAN': unknown }[];
    const [top] = (row?.['QUERY PLAN'] ?? []) as { Plan: Record<string, number> }[];
    const buffers = (top?.Plan['Shared Hit Blocks'] ?? 0) + (top?.Plan['Shared Read Blocks'] ?? 0);
    const traced = [...read.values()].flat();
    expect(traced.length, 'the seed traced no criterion').toBeGreaterThan(100);
    expect(
      traced.some((c) => c.proof !== null),
      'no traced criterion read the verdict proving it',
    ).toBe(true);
    expect(
      buffers,
      `the traced criteria of ${workflowIds.length} designs touched ${buffers} buffers: the plan read every issue criterion once a step, not the index of those proving it`,
    ).toBeLessThanOrEqual(BUFFERS_CEILING);
  }, 120_000);
});
