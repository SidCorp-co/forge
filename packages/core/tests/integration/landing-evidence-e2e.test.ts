/**
 * ISS-2415 (ISS-1993, REQ-137 BC-5 under the owner's ruling of 2027-01-01: record agents' acts, never
 * limit them): every merge mark records the exit of the gate log at the landed commit and the claimed
 * criteria holding no verdict, the issue shows both, and nothing is refused for them. A log whose last
 * line is no `GATE_EXIT=<code>` is still refused at its own door, `GATE_LOG_NO_EXIT_LINE`: it is the
 * record's shape, not the agent's act.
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
import type { Doc } from '../helpers/ecosystem-world.js';
import {
  boxToken,
  builtIssue,
  call,
  codes,
  detail,
  gateLog,
  HEAD,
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

/** The issue as a person's screen reads it: its current mark's record, with what the landing held. */
const shown = async (issue: string): Promise<Doc | null> =>
  ((await call(personToken, 'GET', `/api/issues/${issue}`)).body.markSaid as Doc | null)?.evidence ??
  null;

describe('the merge mark records the gate log at the landed commit, and refuses nothing for it', () => {
  it('marks with no log, records and shows that none is held, and warns in its answer', async () => {
    const id = await reviewed();
    const marked = await markWithoutLog(id);
    expect([marked.status, marked.body.action], JSON.stringify(marked.body)).toEqual([
      200,
      'merged',
    ]);
    expect(marked.body.landingEvidence).toEqual({ gate: null, heads: [HEAD], unjudged: [] });
    expect(String(marked.body.warnings)).toContain('no gate log is recorded at');
    expect(await shown(id)).toEqual({ gate: null, heads: [HEAD], unjudged: [] });
  });

  it('records a passing log at the landed commit, with no warning', async () => {
    const id = await reviewed();
    expect((await gateLog(id)).status).toBe(201);
    const marked = await markWithoutLog(id);
    expect(marked.body.action).toBe('merged');
    expect(await shown(id)).toEqual({ gate: { head: HEAD, exitCode: 0 }, heads: [HEAD], unjudged: [] });
    expect(marked.body.warnings).toEqual([]);
  });

  it('records a log ending a failing exit, naming the code, and still marks', async () => {
    const id = await reviewed();
    expect((await gateLog(id, { log: 'verify: 3 failures\nGATE_EXIT=1\n' })).status).toBe(201);
    const marked = await markWithoutLog(id);
    expect(marked.body.action).toBe('merged');
    expect((await shown(id))?.gate).toEqual({ head: HEAD, exitCode: 1 });
    expect(String(marked.body.warnings)).toContain('ends GATE_EXIT=1');
  });

  it('holds no passing log recorded at another commit to this landing', async () => {
    const id = await reviewed();
    expect((await gateLog(id, { head: 'c'.repeat(40) })).status).toBe(201);
    const marked = await markWithoutLog(id);
    expect(marked.body.action).toBe('merged');
    expect((await shown(id))?.gate).toBeNull();
  });

  it('names each claimed criterion holding no verdict, and still marks', async () => {
    const id = await reviewed();
    await db.execute(
      sql`INSERT INTO issue_criteria (issue_id, n, statement, position) VALUES (${id}, 3, 'The route is documented', 3)`,
    );
    expect((await gateLog(id)).status).toBe(201);
    const marked = await markWithoutLog(id);
    expect([marked.status, marked.body.action]).toEqual([200, 'merged']);
    expect((await shown(id))?.unjudged).toEqual([3]);
    expect(String(marked.body.warnings)).toContain('c3 claimed with no verdict');
    const trail = (await call(personToken, 'GET', `/api/issues/${id}/comments`)).body;
    expect(JSON.stringify(trail)).toContain('Landing evidence:');
  });
});

describe('a project whose gate profile turns landing_evidence off', () => {
  it('still records what the landing held, and its answer warns of nothing', async () => {
    const { id } = await builtIssue(projects.undeclared);
    expect(await logCount(id)).toBe(0);
    const read = await call(personToken, 'GET', `/api/projects/${projects.undeclared}/gates`);
    const gates = await call(personToken, 'PUT', `/api/projects/${projects.undeclared}/gates`, {
      baseRevision: read.body.revision,
      profile: 'yolo',
      reason: 'ISS-2415: the mark records and warns of nothing',
    });
    expect(gates.status, JSON.stringify(gates.body)).toBeLessThan(300);
    const marked = await markWithoutLog(id);
    expect([marked.status, marked.body.action], JSON.stringify(marked.body)).toEqual([
      200,
      'merged',
    ]);
    expect(marked.body.warnings).toEqual([]);
    expect((await shown(id))?.gate).toBeNull();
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
