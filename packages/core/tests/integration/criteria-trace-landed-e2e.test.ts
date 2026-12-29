/**
 * ISS-2355 (FB-1760): a landed issue takes a code no line traces only with `deliveredIn`.
 *
 * @direct-test-of packages/core/src/issues/criteria/tie.ts
 * @direct-test-of packages/core/src/issues/criteria/retract.ts
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import {
  createTestIssue,
  createTestProject,
  createTestUser,
  makeAgreeReady,
  seedIssueStatus,
  truncateAll,
} from '../helpers/factories.js';

const SHIPPED = '0d91ae7c74f70295ede115463b17559e650b5207';

let projectId: string;
let ownerId: string;
let token: string;

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
});

const onProject = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  api(token, method, `/api/projects/${projectId}${path}`, body);

async function agreedRequirement(): Promise<string> {
  const created = await onProject('POST', '/requirements', {
    title: 'Reminders',
    reason: 'planted',
    criteria: [
      { body: 'A nurse sees the reminder' },
      { body: 'A doctor sees the report' },
      { body: 'A patient can opt out' },
    ],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const key = String(created.body.key);
  await makeAgreeReady(projectId, Number(key.slice(4)), ownerId);
  for (const [path, body] of [
    [`/requirements/${key}/revisions/1/propose`, {}],
    [`/requirements/${key}/revisions/1/accept`, { reason: 'Accepted for this test.' }],
    [`/requirements/${key}/agree`, { revision: 1, reason: 'Agreed with the owner for this test.' }],
  ] as const) {
    const r = await onProject('POST', path, body);
    expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(200);
  }
  return key;
}

async function closedIssueOf(req: string | null, seq = 1): Promise<string> {
  const { id } = await createTestIssue(projectId, ownerId, seq, {
    status: 'closed',
    createdAt: new Date(),
    mergedAt: new Date(),
  });
  if (req) {
    const linked = await onProject('POST', `/requirements/${req}/issues`, { issue: `ISS-${seq}` });
    expect(linked.status, JSON.stringify(linked.body)).toBeLessThan(300);
  }
  return id;
}

const DELIVERED_IN = 'packages/reminders/src/notify.ts:sendReminder, shipped in 0d91ae7c';

const trace = (issueId: string, codes: unknown, as = token) =>
  api(as, 'POST', `/api/issues/${issueId}/criteria/traces`, { codes, deliveredIn: DELIVERED_IN });

type Row = { n: number; statement: string; requirementCriterionId: string | null };
const criteriaOf = async (issueId: string) => {
  const r = await api(token, 'GET', `/api/issues/${issueId}/criteria`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.criteria as Row[];
};

const refusalCode = (body: Record<string, unknown>) =>
  (body.error as { refusals?: Array<{ code: string; detail: string }> } | undefined)?.refusals?.[0];

describe('ISS-2355 (FB-1760): a landed issue takes no unjudged criterion it cannot shed', () => {
  const bare = (issueId: string, body: Record<string, unknown>) =>
    api(token, 'POST', `/api/issues/${issueId}/criteria/traces`, body);
  const retract = (issueId: string, n: number, body: Record<string, unknown>) =>
    api(token, 'POST', `/api/issues/${issueId}/criteria/${n}/retract`, body);

  it('refuses a code no line of a closed issue traces, naming where to trace it and the add after landing', async () => {
    const req = await agreedRequirement();
    const issueId = await closedIssueOf(req);
    for (const status of ['closed', 'awaiting_release']) {
      await seedIssueStatus(issueId, status);
      const r = await bare(issueId, { codes: ['BC-3'] });

      expect(r.status, JSON.stringify(r.body)).toBe(422);
      expect(refusalCode(r.body)).toMatchObject({
        code: 'CRITERIA_TRACE_LANDED',
        detail: expect.stringMatching(
          new RegExp(
            `this issue is \`${status}\`.*${req} BC-3.*unjudged criterion.*open issue that builds it.*record why it is undelivered.*deliveredIn`,
          ),
        ),
      });
    }
    expect(await criteriaOf(issueId)).toHaveLength(0);
  });

  it('adds it on an open issue as today, and refuses deliveredIn there by name', async () => {
    const req = await agreedRequirement();
    const issueId = await closedIssueOf(req);
    await seedIssueStatus(issueId, 'in_progress');

    const misplaced = await bare(issueId, { codes: ['BC-3'], deliveredIn: DELIVERED_IN });
    const r = await bare(issueId, { codes: ['BC-3'] });

    expect(refusalCode(misplaced.body)).toMatchObject({
      code: 'CRITERIA_INPUT_INVALID',
      detail: expect.stringContaining('`deliveredIn` is for an issue past its build'),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await criteriaOf(issueId)).map((c) => c.statement)).toEqual([
      `(${req} BC-3) A patient can opt out`,
    ]);
  });

  it('adds it to a closed issue whose shipped code delivers it, recording where on its history', async () => {
    const req = await agreedRequirement();
    const issueId = await closedIssueOf(req);

    const r = await bare(issueId, { codes: ['BC-3'], deliveredIn: DELIVERED_IN });

    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await criteriaOf(issueId)).map((c) => c.statement)).toEqual([
      `(${req} BC-3) A patient can opt out`,
    ]);
    const [row] = [
      ...(await db.execute(sql`
        SELECT actor_id, payload FROM activity_log
         WHERE issue_id = ${issueId} AND action = 'issue.criterion.traced_after_landing'`)),
    ] as Array<{ actor_id: string; payload: { n: number; code: string; deliveredIn: string } }>;
    expect(row).toMatchObject({
      actor_id: ownerId,
      payload: { n: 1, code: 'BC-3', deliveredIn: DELIVERED_IN },
    });
  });

  it('retracts the FB-1760 line the lock kept, with who and why, and the requirement reads it untraced', async () => {
    const req = await agreedRequirement();
    const issueId = await closedIssueOf(req);
    await seedIssueStatus(issueId, 'in_progress');
    const put = await api(token, 'PUT', `/api/issues/${issueId}/criteria`, {
      criteria: [{ n: 1, statement: 'The reminder lists every due dose' }],
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    await seedIssueStatus(issueId, 'closed');
    expect((await trace(issueId, ['BC-3'])).status).toBe(201);
    const locked = await api(token, 'PUT', `/api/issues/${issueId}/criteria`, {
      criteria: [{ n: 1, statement: 'The reminder lists every due dose' }],
    });
    expect(refusalCode(locked.body)?.code).toBe('CRITERIA_LOCKED');

    const r = await retract(issueId, 2, { reason: 'Nothing ISS-1 shipped delivers BC-3.' });

    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await criteriaOf(issueId)).map((c) => [c.n, c.statement])).toEqual([
      [1, 'The reminder lists every due dose'],
    ]);
    const [row] = [
      ...(await db.execute(sql`
        SELECT actor_id, payload FROM activity_log
         WHERE issue_id = ${issueId} AND action = 'issue.criterion.trace_retracted'`)),
    ] as Array<{ actor_id: string; payload: { n: number; reason: string; untied: boolean } }>;
    expect(row).toMatchObject({
      actor_id: ownerId,
      payload: { n: 2, reason: 'Nothing ISS-1 shipped delivers BC-3.', untied: false },
    });
    const [issue] = [
      ...(await db.execute(sql`SELECT acceptance_criteria FROM issues WHERE id = ${issueId}`)),
    ] as Array<{ acceptance_criteria: string }>;
    expect(issue?.acceptance_criteria).toBe('1. The reminder lists every due dose');
    const detail = await onProject('GET', `/requirements/${req}`);
    const coverage = (
      detail.body as { standing: { coverage: Array<{ code: string; issues: unknown[] }> } }
    ).standing.coverage;
    expect(coverage.find((c) => c.code === 'BC-3')?.issues).toHaveLength(0);
  });

  it('unties a tied line instead of retiring it, keeping the words it had', async () => {
    const req = await agreedRequirement();
    const issueId = await closedIssueOf(req);
    await seedIssueStatus(issueId, 'in_progress');
    await api(token, 'PUT', `/api/issues/${issueId}/criteria`, {
      criteria: [{ n: 1, statement: 'The reminder lists every due dose' }],
    });
    await seedIssueStatus(issueId, 'closed');
    expect((await bare(issueId, { ties: [{ n: 1, code: 'BC-1' }] })).status).toBe(201);

    const r = await retract(issueId, 1, { reason: 'Tied to the wrong BC.' });

    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(
      (await criteriaOf(issueId)).map((c) => [c.n, c.statement, c.requirementCriterionId]),
    ).toEqual([[1, 'The reminder lists every due dose', null]]);
  });

  it('refuses to retract a judged line, a line that traces nothing, and one on a dropped issue', async () => {
    const req = await agreedRequirement();
    const issueId = await closedIssueOf(req);
    await seedIssueStatus(issueId, 'in_progress');
    await api(token, 'PUT', `/api/issues/${issueId}/criteria`, {
      criteria: [{ n: 1, statement: 'The reminder lists every due dose' }],
    });
    await seedIssueStatus(issueId, 'closed');
    expect((await trace(issueId, ['BC-3'])).status).toBe(201);
    const v = await api(token, 'POST', `/api/issues/${issueId}/verdicts`, {
      criterion: 2,
      verdict: 'pass',
      reason: 'Seen on the live deployment',
      identity: { kind: 'commit', sha: SHIPPED },
      evidence: ['opt-out-1440.png'],
    });
    expect(v.status, JSON.stringify(v.body)).toBe(201);

    const judged = await retract(issueId, 2, { reason: 'wrong' });
    const untraced = await retract(issueId, 1, { reason: 'wrong' });
    const noReason = await retract(issueId, 2, {});
    await seedIssueStatus(issueId, 'dropped');
    const dropped = await retract(issueId, 2, { reason: 'wrong' });

    expect(refusalCode(judged.body)).toMatchObject({
      code: 'CRITERION_RETRACT_JUDGED',
      detail: expect.stringContaining('/supersede'),
    });
    expect(refusalCode(untraced.body)?.code).toBe('CRITERION_RETRACT_NOT_TRACED');
    expect(noReason.status).toBe(400);
    expect(refusalCode(dropped.body)?.code).toBe('CRITERIA_LOCKED');
    expect(await criteriaOf(issueId)).toHaveLength(2);
  });
});
