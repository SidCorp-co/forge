// ISS-2304: `GET /api/projects/health` took each project's newest run write with
// `max(updated_at) ... GROUP BY project_id` over `pipeline_runs`, which read every run the project
// holds with its metadata: 11,063 buffers (46 ms) for the 44 thousand runs a planted project holds,
// on a page that waits for it (4.7 s on forge-dev). This plants a project with many runs and holds
// the statement that answers the newest run write to the buffers its plan touches, and its answer
// to the newest `updated_at` the project's runs hold.
// @direct-test-of packages/core/src/health/project-health.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser } from '../helpers/factories.js';

const RUNS = 20_000;
/** One index entry deep, a project: a few buffers; read whole, one for every few runs. */
const BUFFERS_CEILING = 100;

let projectId: string;

beforeAll(async () => {
  testEnv();
  const owner = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(owner)).id;
  await db.execute(sql`
    INSERT INTO pipeline_runs (project_id, kind, status, started_at, finished_at, updated_at, metadata)
    SELECT ${projectId}, 'system', 'completed', now() - make_interval(mins => g), now() - make_interval(mins => g),
           now() - make_interval(mins => g), jsonb_build_object('pad', repeat('x', 1500))
      FROM generate_series(1, ${RUNS}) g`);
  await db.execute(sql`ANALYZE pipeline_runs`);
}, 120_000);

afterAll(closeWorld);

type Unsafe = (text: string, params?: unknown[]) => PromiseLike<unknown>;

describe("a project's newest run write, as the health read asks it", () => {
  it('is read from an index entry, not from every run the project holds', async () => {
    const { readHealthAggregates } = await import('../../src/health/project-health.js');
    const client = (db as unknown as { $client: { unsafe: Unsafe } }).$client;
    const unsafe = client.unsafe;
    const sent: { text: string; params: unknown[] }[] = [];
    client.unsafe = ((text: string, params?: unknown[]) => {
      sent.push({ text, params: params ?? [] });
      return unsafe.call(client, text, params);
    }) as Unsafe;
    let aggregates: Awaited<ReturnType<typeof readHealthAggregates>>;
    try {
      aggregates = await readHealthAggregates([projectId]);
    } finally {
      client.unsafe = unsafe;
    }
    const asks = sent.filter((s) => /updated_at/.test(s.text) && /pipeline_runs/.test(s.text));
    expect(asks, 'the read sent no statement for the newest run write').toHaveLength(1);
    const [row] = (await (
      db as unknown as {
        $client: { unsafe: (t: string, p?: unknown[]) => Promise<{ 'QUERY PLAN': unknown }[]> };
      }
    ).$client.unsafe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${asks[0]?.text}`, asks[0]?.params)) as {
      'QUERY PLAN': unknown;
    }[];
    const [top] = (row?.['QUERY PLAN'] ?? []) as { Plan: Record<string, number> }[];
    const buffers = (top?.Plan['Shared Hit Blocks'] ?? 0) + (top?.Plan['Shared Read Blocks'] ?? 0);
    expect(
      buffers,
      `the newest run write of a project holding ${RUNS} runs touched ${buffers} buffers: the plan read the runs, not an index entry`,
    ).toBeLessThanOrEqual(BUFFERS_CEILING);
    const [newest] = (await db.execute(
      sql`SELECT max(updated_at) AS at FROM pipeline_runs WHERE project_id = ${projectId}`,
    )) as unknown as { at: string | Date }[];
    const answered = aggregates.runActivityRows.find((r) => r.projectId === projectId);
    expect(new Date(answered?.lastAt ?? 0).getTime()).toBe(new Date(newest?.at ?? 1).getTime());
  }, 120_000);
});
