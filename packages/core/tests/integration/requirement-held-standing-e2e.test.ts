// @direct-test-of packages/core/src/requirements/standing-held.ts
// @direct-test-of packages/core/src/requirements/standing.ts

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
  makeAgreeReady,
  truncateAll,
} from '../helpers/factories.js';

let projectId = '';
let ownerId = '';
let token = '';

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
  await bindTestRunner(projectId, await createTestDevice(ownerId));
});

type Answer = { status: number; body: Record<string, unknown> };
type Wait = { act: string; rule: string; dueAt: string | null };

const onProject = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  api(token, method, `/api/projects/${projectId}${path}`, body);

async function ok(r: Promise<Answer>) {
  const res = await r;
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body;
}

const DAY = 86_400_000;

async function agreedLongAgo(): Promise<string> {
  const created = await ok(
    onProject('POST', '/requirements', {
      title: 'Cleanup releases',
      reason: 'planted',
      criteria: [{ body: 'A cleanup run is released without a waiting issue' }],
    }),
  );
  const key = String(created.key);
  await makeAgreeReady(projectId, Number(key.slice(4)), ownerId);
  await ok(onProject('POST', `/requirements/${key}/revisions/1/propose`, {}));
  await ok(
    onProject('POST', `/requirements/${key}/revisions/1/accept`, { reason: 'Accepted here.' }),
  );
  await ok(
    onProject('POST', `/requirements/${key}/agree`, { revision: 1, reason: 'Agreed here.' }),
  );
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 5 * DAY);
  return key;
}

const decide = (key: string, reversedWhen: string) =>
  ok(
    onProject('POST', `/requirements/${key}/comments`, {
      intent: 'decision',
      decision: {
        decision: 'REQ-158 is delivered by its criteria on ISS-2276; no new issue is filed.',
        reason: 'An issue serves one requirement, so the fold cannot carry the trace.',
        reversedWhen,
      },
    }),
  );

async function waitsOf(key: string): Promise<{ page: Wait; standings: Wait }> {
  const page = (
    (await ok(onProject('GET', `/requirements/${key}`))).standing as {
      waitingOn: Wait;
    }
  ).waitingOn;
  const listed = (await ok(onProject('GET', '/standings'))).standings as {
    subject: { key: string };
    waitingOn: Wait;
  }[];
  const standing = listed.find((s) => s.subject.key === key);
  expect(standing, `${key} is in the standings read`).toBeDefined();
  return { page, standings: (standing as { waitingOn: Wait }).waitingOn };
}

const OVERDUE = /\bnow\b|overdue/i;
// REQ-158's decision shape (a date, then what happens if nothing is recorded by it), dated on the
// test clock so the decision is live whatever day the suite runs
const req158Until = (on: string) =>
  `${on}: if no requirement verdict has been recorded by then, undo the drop of ISS-2334 (issues.undo) and remove c56-c62 from ISS-2276`;

describe('an agreed requirement a live decision holds (ISS-2096 c34)', () => {
  it('reads break down now, overdue, with no decision', async () => {
    const key = await agreedLongAgo();
    const { page, standings } = await waitsOf(key);
    expect(page.act).toMatch(/^break down now; overdue since \d{4}-\d{2}-\d{2}$/);
    expect(standings.act).toBe(page.act);
  });

  it('leads with the decision and when it lapses, on its page and in the standings read', async () => {
    const key = await agreedLongAgo();
    const on = new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10);
    await decide(key, req158Until(on));
    const { page, standings } = await waitsOf(key);
    expect(page.act).toMatch(
      new RegExp(`^held by a decision while ${on}: if no requirement verdict`),
    );
    expect(page.act).toMatch(/; then break down$/);
    expect(page.act).not.toMatch(OVERDUE);
    expect(page.rule).not.toMatch(OVERDUE);
    expect(page.dueAt).toBeNull();
    expect(standings.act).toBe(page.act);
    expect(standings.rule).not.toMatch(OVERDUE);
  });

  it('reads a dated decision as until that date', async () => {
    const key = await agreedLongAgo();
    const nextWeek = new Date(Date.now() + 7 * DAY).toISOString().slice(0, 10);
    await decide(key, nextWeek);
    const { page, standings } = await waitsOf(key);
    expect(page.act).toBe(`held by a decision until ${nextWeek}; then break down`);
    expect(standings.act).toBe(page.act);
  });

  it('says overdue again once the newest decision has lapsed', async () => {
    const key = await agreedLongAgo();
    await decide(key, new Date(Date.now() - DAY).toISOString().slice(0, 10));
    const { page, standings } = await waitsOf(key);
    expect(page.act).toMatch(/^break down now; overdue since /);
    expect(standings.act).toBe(page.act);
  });
});
