// ISS-2304: the standing rows statement is held to the buffers its plan touches.
// @direct-test-of packages/core/src/issues/standing-rows.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';

const ISSUES = 40;
const HISTORY = 400;
const BUFFERS_CEILING = 3000;

let projectId: string;

beforeAll(async () => {
  testEnv();
  const owner = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(owner)).id;
  for (let seq = 1; seq <= ISSUES; seq++)
    await createTestIssue(projectId, owner, seq, { status: 'open', createdAt: new Date() });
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
