/**
 * ISS-1993 (REQ-137 BC-5): Forge checks the evidence of a landing. The merge mark on a project that
 * declares the merge check is refused `MERGE_GATE_LOG_MISSING` unless a gate log ending `GATE_EXIT=0`
 * stands at the landed commit, and `MERGE_VERDICT_MISSING` while a live criterion holds no verdict,
 * each naming what is missing. A log whose last line is no `GATE_EXIT=<code>` is refused at its own
 * door, `GATE_LOG_NO_EXIT_LINE`, and writes nothing.
 *
 * @direct-test-of packages/core/src/issues/gate-log.ts
 * @direct-test-of packages/core/src/issues/mark-preconditions.ts
 * @direct-test-of packages/core/src/issues/merge-routes.ts
 * @direct-test-of packages/core/src/db/schema-issue-gate-logs.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld } from '../helpers/ecosystem-world.js';
import {
  boxToken,
  builtIssue,
  call,
  codes,
  detail,
  gateLog,
  markWithoutLog,
  personToken,
  post,
  projects,
  review,
  runOnBox,
  startReviewWorld,
} from '../helpers/review-world.js';

beforeAll(startReviewWorld, 120_000);
afterAll(async () => {
  await closeWorld();
});

const logCount = async (issue: string): Promise<number> =>
  Number(
    (
      (await db.execute(
        sql`SELECT count(*)::int AS n FROM issue_gate_logs WHERE issue_id = ${issue}`,
      )) as unknown as Array<{ n: number }>
    )[0]?.n,
  );

/** An issue built and reviewed by another run, so only the evidence this suite asks for can refuse its mark. */
async function reviewed(): Promise<string> {
  const { id } = await builtIssue(projects.catalog);
  const reviewer = await runOnBox(projects.catalog);
  expect((await post(boxToken, id, review({ run: reviewer }))).status).toBe(201);
  return id;
}

describe('the gate log door refuses a log that does not say how the gate ended', () => {
  it('refuses a log with no GATE_EXIT line, naming it, and writes nothing', async () => {
    const { id } = await builtIssue(projects.catalog);
    const res = await gateLog(id, { log: 'verify: 0 failures\nall green\n' });
    expect([res.status, codes(res)]).toEqual([422, ['GATE_LOG_NO_EXIT_LINE']]);
    expect(detail(res)).toContain('GATE_EXIT=<code>');
    expect(await logCount(id)).toBe(0);
  });

  it('reads only the last line: a GATE_EXIT=0 followed by more output is refused', async () => {
    const { id } = await builtIssue(projects.catalog);
    const res = await gateLog(id, { log: 'GATE_EXIT=0\nstill running the suite\n' });
    expect(codes(res)).toEqual(['GATE_LOG_NO_EXIT_LINE']);
    expect(await logCount(id)).toBe(0);
  });

  it('refuses an abbreviated sha by name', async () => {
    const { id } = await builtIssue(projects.catalog);
    const res = await gateLog(id, { head: 'aaaa' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('head');
    expect(await logCount(id)).toBe(0);
  });
});

describe('the merge mark asks for the gate log at the landed commit', () => {
  it('refuses a mark with no log, naming what is missing, then marks once GATE_EXIT=0 is recorded at it', async () => {
    const id = await reviewed();
    const refused = await markWithoutLog(id);
    expect([refused.status, codes(refused)]).toEqual([422, ['MERGE_GATE_LOG_MISSING']]);
    expect(detail(refused)).toContain('no gate log is recorded at');
    expect(detail(refused)).toContain('POST /api/issues/:id/gate-log');
    expect((await gateLog(id)).status).toBe(201);
    const marked = await markWithoutLog(id);
    expect([marked.status, marked.body.action]).toEqual([200, 'merged']);
  });

  it('refuses a log ending a failing exit, naming the code', async () => {
    const id = await reviewed();
    expect((await gateLog(id, { log: 'verify: 3 failures\nGATE_EXIT=1\n' })).status).toBe(201);
    const refused = await markWithoutLog(id);
    expect(codes(refused)).toEqual(['MERGE_GATE_LOG_MISSING']);
    expect(detail(refused)).toContain('ends GATE_EXIT=1, not GATE_EXIT=0');
  });

  it('refuses a passing log recorded at another commit', async () => {
    const id = await reviewed();
    expect((await gateLog(id, { head: 'c'.repeat(40) })).status).toBe(201);
    const refused = await markWithoutLog(id);
    expect(codes(refused)).toEqual(['MERGE_GATE_LOG_MISSING']);
    expect(detail(refused)).toContain('no gate log is recorded at');
  });

  it('refuses a mark while a live criterion holds no verdict, naming the criterion', async () => {
    const id = await reviewed();
    await db.execute(
      sql`INSERT INTO issue_criteria (issue_id, n, statement, position) VALUES (${id}, 3, 'The route is documented', 3)`,
    );
    expect((await gateLog(id)).status).toBe(201);
    const refused = await markWithoutLog(id);
    expect([refused.status, codes(refused)]).toEqual([422, ['MERGE_VERDICT_MISSING']]);
    expect(detail(refused)).toContain('criterion 3');
    expect(detail(refused)).not.toContain('criterion 1');
    const verdict = await call(personToken, 'POST', `/api/issues/${id}/verdicts`, {
      criterion: 3,
      verdict: 'pass',
      reason: 'read it',
      identity: { kind: 'commit', sha: 'a'.repeat(40) },
      withoutClip: 'judged by its probe: nothing on screen to record',
      probe: { kind: 'command', command: { argv: ['node', 'probe.mjs'] }, expect: { exitCode: 0 } },
    });
    expect(verdict.status, JSON.stringify(verdict.body)).toBeLessThan(300);
    expect((await markWithoutLog(id)).body.action).toBe('merged');
  });
});

describe('the gate asks only where the project declares the merge check', () => {
  it('marks a merge on a project that does not declare it with no gate log and no verdict, as every landing did before', async () => {
    const { id } = await builtIssue(projects.undeclared);
    expect(await logCount(id)).toBe(0);
    const marked = await markWithoutLog(id);
    expect([marked.status, marked.body.action], JSON.stringify(marked.body)).toEqual([
      200,
      'merged',
    ]);
  });
});

describe('a stored gate log carries no secret', () => {
  it('scrubs a bearer token out of the kept tail while the exit line still reads', async () => {
    const id = await reviewed();
    const res = await gateLog(id, {
      log: 'curl -H "Authorization: Bearer abcdef0123456789abcdef0123456789"\nGATE_EXIT=0\n',
    });
    expect(res.status).toBe(201);
    const [row] = (await db.execute(
      sql`SELECT log_tail FROM issue_gate_logs WHERE issue_id = ${id}`,
    )) as unknown as Array<{ log_tail: string }>;
    expect(row?.log_tail).not.toContain('abcdef0123456789abcdef0123456789');
    expect(row?.log_tail).toContain('GATE_EXIT=0');
  });
});
