/**
 * A live criterion is a watch stored on the issue, and each outcome is shown by a planted case
 * (ISS-1638, REQ-122 BC-13 to BC-15): the expected behaviour in the log records a pass citing its
 * rows; the bad pattern reopens the issue by itself citing them; nothing by the deadline lists it
 * unwitnessed and blocks nothing. A watch no core table can read, a pattern Postgres cannot compile
 * and a deadline already past are refused by name when it is stored.
 *
 * @direct-test-of packages/core/src/issues/watches/watch-store.ts
 * @direct-test-of packages/core/src/issues/watches/watch-settle.ts
 * @direct-test-of packages/core/src/issues/watches/watch-sources.ts
 * @direct-test-of packages/core/src/issues/watches/watch-routes.ts
 * @direct-test-of packages/core/src/db/schema-issue-watches.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestRunSession,
  createTestUser,
  rows,
} from '../helpers/factories.js';

let token = '';
let userId = '';
let projectId = '';
let sessionId = '';
let seq = 0;
let eventSeq = 0;
let settle: typeof import('../../src/issues/watches/watch-settle.js');

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  settle = await import('../../src/issues/watches/watch-settle.js');
  await startQueue();
  const user = await createTestUser({ verified: true });
  userId = user.id;
  token = await userToken(user.id);
  projectId = (await createTestProject(user.id)).id;
  await addProjectMember(projectId, user.id, 'admin');
  const deviceId = await createTestDevice(user.id);
  const runId = await createTestRunSession(projectId, deviceId, new Date(), null);
  const [s] = await rows<{ id: string }>(
    sql`SELECT id FROM agent_sessions WHERE pipeline_run_id = ${runId}`,
  );
  sessionId = s?.id ?? '';
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

const logged = async (text: string) => {
  eventSeq += 1;
  await rows(sql`
    INSERT INTO agent_session_events (agent_session_id, kind, data, seq)
    VALUES (${sessionId}, 'stdout', ${JSON.stringify({ text })}::jsonb, ${eventSeq})`);
};

const closedIssue = async () => {
  seq += 1;
  return createTestIssue(projectId, userId, seq, {
    status: 'closed',
    createdAt: new Date(),
    mergedAt: new Date(),
  });
};

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

const watch = async (issueId: string, over: Doc = {}) =>
  api(token, 'POST', `/api/issues/${issueId}/watches`, {
    source: 'agent_session_events',
    expectedPattern: 'room answered in plain words',
    badPattern: 'internal id leaked',
    deadline: inAnHour(),
    criterion: 2,
    ...over,
  });

const stored = async (id: string) =>
  (await rows<Doc>(sql`SELECT * FROM issue_watches WHERE id = ${id}`))[0] as Doc;
const statusOf = async (id: string) =>
  (await rows<{ status: string }>(sql`SELECT status FROM issues WHERE id = ${id}`))[0]?.status;

describe('a watch is stored on the issue, or refused by name', () => {
  it('stores a readable watch and lists it', async () => {
    const issue = await closedIssue();
    const res = await watch(issue.id);
    expect(res.status).toBe(201);
    const listed = (await api(token, 'GET', `/api/issues/${issue.id}/watches`)).body as Doc;
    expect(listed.watches).toHaveLength(1);
    expect(listed.watches[0]).toMatchObject({ status: 'open', criterion: 2 });
  });

  it.each([
    ['a source nothing in core reads', { source: 'sentry' }, 'WATCH_SOURCE_NOT_READABLE'],
    ['a source that does not exist', { source: 'tea_leaves' }, 'WATCH_SOURCE_UNKNOWN'],
    ['a pattern Postgres cannot compile', { badPattern: '(unclosed' }, 'WATCH_PATTERN_INVALID'],
    ['a deadline already past', { deadline: '2020-01-01T00:00:00Z' }, 'WATCH_DEADLINE_PAST'],
  ])('refuses %s by name', async (_name, over, code) => {
    const issue = await closedIssue();
    const res = await watch(issue.id, over);
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain(code);
    expect(await rows(sql`SELECT 1 FROM issue_watches WHERE issue_id = ${issue.id}`)).toHaveLength(
      0,
    );
  });
});

describe('each outcome, by a planted case', () => {
  it('the expected behaviour in the log records a pass citing its rows', async () => {
    const issue = await closedIssue();
    const id = ((await watch(issue.id, { expectedPattern: 'pass-marker-aaa' })).body as Doc).id;
    await logged('the room said pass-marker-aaa to the member');
    await settle.settleWatches();
    const row = await stored(id);
    expect(row.status).toBe('passed');
    expect(JSON.stringify(row.evidence)).toContain('pass-marker-aaa');
    expect(await statusOf(issue.id)).toBe('closed');
  });

  it('the bad pattern reopens the issue by itself, citing the rows', async () => {
    const issue = await closedIssue();
    const id = ((await watch(issue.id, { badPattern: 'leak-marker-bbb' })).body as Doc).id;
    await logged('the room said leak-marker-bbb to the member');
    await settle.settleWatches();
    const row = await stored(id);
    expect(row.status).toBe('tripped');
    expect(JSON.stringify(row.evidence)).toContain('leak-marker-bbb');
    expect(await statusOf(issue.id)).toBe('reopen');
  });

  it('a bad row beats an expected one in the same window', async () => {
    const issue = await closedIssue();
    const id = (
      (await watch(issue.id, { expectedPattern: 'both-good-ccc', badPattern: 'both-bad-ccc' }))
        .body as Doc
    ).id;
    await logged('both-good-ccc and both-bad-ccc');
    await settle.settleWatches();
    expect((await stored(id)).status).toBe('tripped');
  });

  it('nothing by the deadline lists it unwitnessed and blocks nothing', async () => {
    const issue = await closedIssue();
    const id = ((await watch(issue.id, { expectedPattern: 'never-seen-ddd' })).body as Doc).id;
    const early = await settle.settleWatches(new Date());
    expect((await stored(id)).status).toBe('open');
    expect(early.unwitnessed).toBe(0);
    const late = new Date(Date.now() + 2 * 3_600_000);
    await settle.settleWatches(late);
    expect((await stored(id)).status).toBe('unwitnessed');
    expect(await statusOf(issue.id)).toBe('closed');
    const line = await settle.unwitnessedWatchLine(
      new Date(late.getTime() - 60_000),
      new Date(late.getTime() + 60_000),
      projectId,
    );
    expect(line).toContain('nothing observed');
    expect(line).toContain('block nothing');
  });

  it('a row made before the watch was armed counts for nothing', async () => {
    await logged('stale-marker-eee');
    const issue = await closedIssue();
    const id = ((await watch(issue.id, { expectedPattern: 'stale-marker-eee' })).body as Doc).id;
    await settle.settleWatches();
    expect((await stored(id)).status).toBe('open');
  });
});
