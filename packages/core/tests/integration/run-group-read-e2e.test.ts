// ISS-2304: the newest run of each issue (`GET runs/standing`, Needs you, standings) weighs the runs
// that carry a run group through a CTE reading `r.metadata ? 'runGroup'` over every run of the
// project and their wide metadata: 12.9 to 23.9 thousand buffers for 44 thousand planted runs, none
// of them carrying a group. The statement now says the key itself, so the partial index of runs that
// carry one (`pipeline_runs_run_group_idx`, migration 0809) answers it. This plants a project with
// many runs, none grouped but one, and holds the statement to the buffers its plan touches and its
// answer to the run that carries the group.
// @direct-test-of packages/core/src/runs/read.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';

const RUNS = 20_000;
const BUFFERS_CEILING = 600;

let projectId: string;
let issueId: string;

beforeAll(async () => {
  testEnv();
  const owner = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(owner)).id;
  issueId = (await createTestIssue(projectId, owner, 1, { status: 'open', createdAt: new Date() })).id;
  await db.execute(sql`
    INSERT INTO pipeline_runs (project_id, kind, status, started_at, finished_at, metadata)
    SELECT ${projectId}, 'system', 'completed', now() - make_interval(mins => g), now() - make_interval(mins => g),
           jsonb_build_object('pad', repeat('x', 1500))
      FROM generate_series(1, ${RUNS}) g`);
  await db.execute(sql`
    INSERT INTO pipeline_runs (project_id, kind, status, started_at, metadata)
    VALUES (${projectId}, 'system', 'running', now(), jsonb_build_object('runGroup', jsonb_build_array('ISS-1')))`);
  await db.execute(sql`ANALYZE pipeline_runs`);
}, 120_000);

afterAll(closeWorld);

type Unsafe = (text: string, params?: unknown[]) => PromiseLike<unknown>;

describe('the newest run of an issue, as the standing asks it', () => {
  it('finds the runs that carry a group through their index, not by reading every run', async () => {
    const { withReadMemo } = await import('../../src/db/read-memo.js');
    const { latestRunsOfIssues } = await import('../../src/runs/read.js');
    const client = (db as unknown as { $client: { unsafe: Unsafe } }).$client;
    const unsafe = client.unsafe;
    const sent: { text: string; params: unknown[] }[] = [];
    client.unsafe = ((text: string, params?: unknown[]) => {
      sent.push({ text, params: params ?? [] });
      return unsafe.call(client, text, params);
    }) as Unsafe;
    let latest: Awaited<ReturnType<typeof latestRunsOfIssues>>;
    try {
      latest = await withReadMemo(() => latestRunsOfIssues(projectId, [issueId], null));
    } finally {
      client.unsafe = unsafe;
    }
    const asks = sent.filter((s) => s.text.includes('grouped AS MATERIALIZED'));
    expect(asks, 'the read sent no statement for the newest run of the issue').toHaveLength(1);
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
      `the newest run of one issue in a project holding ${RUNS} runs touched ${buffers} buffers: the plan read the runs, not the index of those that carry a group`,
    ).toBeLessThanOrEqual(BUFFERS_CEILING);
    expect(latest.map((l) => l.issueId)).toEqual([issueId]);
  }, 120_000);
});
