// ISS-2304: every read that derives an issue's standing (the open list, standings, Needs you,
// Activity, the forecast) sends one statement for its rows, and that statement looked for each
// issue's newest reasoned decision with `a.action = 'record.decision'`. The partial index that
// holds record events (`activity_log_record_issue_idx`, `WHERE action LIKE 'record.%'`) is chosen
// only where the statement says `LIKE 'record.%'` itself, so the planner read every activity row
// of every issue and filtered them: at 300 rows of history an issue, 400 open issues touched
// 128,131 buffers (278 ms) and, with the same read repeated by each route, the page waited on it.
// This plants issues with a long history and holds the rows statement to the buffers its plan
// touches: the history an issue holds must not be what a read of its row pays for.
// @direct-test-of packages/core/src/issues/standing-rows.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';

const ISSUES = 40;
const HISTORY = 400;
/** With the index chosen the statement touches about a dozen buffers an issue; read whole, 400 a row. */
const BUFFERS_CEILING = 3000;

let projectId: string;

beforeAll(async () => {
  testEnv();
  const owner = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(owner)).id;
  for (let seq = 1; seq <= ISSUES; seq++)
    await createTestIssue(projectId, owner, seq, { status: 'open', createdAt: new Date() });
  // history accumulates across issues over time, so one issue's rows lie on many pages, as on forge-dev
  await db.execute(sql`
    INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload, created_at)
    SELECT i.id, 'user', ${owner}, 'human', 'issue.statusChanged',
           jsonb_build_object('from', 'open', 'to', 'in_progress'), now() - make_interval(mins => g)
      FROM issues i CROSS JOIN generate_series(1, ${HISTORY}) g WHERE i.project_id = ${projectId}
     ORDER BY g, i.id`);
  await db.execute(sql`ANALYZE activity_log`);
  await db.execute(sql`ANALYZE issues`);
}, 120_000);

afterAll(closeWorld);

type Unsafe = (
  text: string,
  params?: unknown[],
) => PromiseLike<unknown> & { handle: () => unknown };

/** The statements `read` sends, each with its text and bound values. */
async function sentBy(
  read: () => Promise<unknown>,
): Promise<{ text: string; params: unknown[] }[]> {
  const client = (db as unknown as { $client: { unsafe: Unsafe } }).$client;
  const unsafe = client.unsafe;
  const sent: { text: string; params: unknown[] }[] = [];
  client.unsafe = ((text: string, params?: unknown[]) => {
    sent.push({ text, params: params ?? [] });
    return unsafe.call(client, text, params);
  }) as Unsafe;
  try {
    await read();
  } finally {
    client.unsafe = unsafe;
  }
  return sent;
}

describe('the rows an issue standing reads', () => {
  it('cost no more than the index of record events reads, whatever history an issue holds', async () => {
    const { issueRowsIn } = await import('../../src/issues/standing-rows.js');
    const statements = await sentBy(() => issueRowsIn(projectId, 'open', 500));
    const rows = statements.find((s) => s.text.includes('SELECT i.id, i.project_id, i.iss_seq'));
    expect(rows, 'the read sent no statement for its rows').toBeDefined();
    const client = (
      db as unknown as {
        $client: { unsafe: (t: string, p?: unknown[]) => Promise<{ 'QUERY PLAN': unknown }[]> };
      }
    ).$client;
    const [row] = await client.unsafe(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${rows?.text}`,
      rows?.params,
    );
    const [top] = (row?.['QUERY PLAN'] ?? []) as { Plan: Record<string, number> }[];
    const buffers = (top?.Plan['Shared Hit Blocks'] ?? 0) + (top?.Plan['Shared Read Blocks'] ?? 0);
    expect(
      buffers,
      `the rows of ${ISSUES} open issues holding ${HISTORY} activity rows each touched ${buffers} buffers: the planner read each issue's whole history (activity_log_record_issue_idx is chosen only where the statement says LIKE 'record.%')`,
    ).toBeLessThanOrEqual(BUFFERS_CEILING);
  }, 120_000);
});
