/**
 * @direct-test-of packages/core/src/issues/fail-return.ts
 * @direct-test-of packages/core/src/issues/transition-faults.ts
 * @direct-test-of packages/core/src/issues/transition-guards.ts
 * @direct-test-of packages/contracts/src/refusal-ways.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_POLICY } from '../../src/project-config/default-policy.js';
import { type ApiResponse, api, userToken } from '../helpers/api.js';
import { closeWorld, settleOutbox, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
  seedIssueStatus,
  truncateAll,
} from '../helpers/factories.js';
import { plantLiveBuild } from '../helpers/live-build.js';
import { releaseMove } from '../helpers/release-move.js';

const NEW = '2222222222222222222222222222222222222222';
const LIVE = '9999999999999999999999999999999999999999';

let ownerId: string;
let token: string;
let issueId: string;
let unplant: (() => void) | null = null;

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await settleOutbox();
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  const projectId = (
    await createTestProject(ownerId, { policy: { ...DEFAULT_POLICY, qa: 'independent' } })
  ).id;
  token = await userToken(ownerId);
  unplant = plantLiveBuild(LIVE, { [NEW]: true });
  issueId = (
    await createTestIssue(projectId, ownerId, 1, {
      status: 'open',
      createdAt: new Date('2026-10-01T00:00:00Z'),
      mergedAt: new Date('2026-10-20T00:00:00Z'),
    })
  ).id;
  await rows(sql`UPDATE issues SET merged_commit_sha = ${NEW} WHERE id = ${issueId}`);
  const put = await api(token, 'PUT', `/api/issues/${issueId}/criteria`, {
    criteria: [{ n: 1, statement: 'Health answers the version' }],
  });
  expect(put.status, JSON.stringify(put.body)).toBeLessThan(300);
  await seedIssueStatus(issueId, 'closed');
});

afterEach(() => {
  unplant?.();
  unplant = null;
});

async function judged(verdict: 'pass' | 'fail') {
  const res = await api(token, 'POST', `/api/issues/${issueId}/verdicts`, {
    criterion: 1,
    verdict,
    reason: verdict === 'pass' ? 'answers' : 'gone',
    identity: { kind: 'commit', sha: NEW },
    evidence: ['healthz.txt'],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  await settleOutbox();
}

const move = (toStatus: string) =>
  api(token, 'POST', `/api/issues/${issueId}/transition`, { toStatus });

function refusal(res: ApiResponse): { code: string; detail: string } {
  const listed = (res.body.error as { refusals?: { code: string; detail: string }[] } | undefined)
    ?.refusals;
  return listed?.[0] ?? { code: String(res.body.code), detail: String(res.body.detail) };
}

async function reopenedAllPassing() {
  await judged('fail');
  const [row] = await rows<{ status: string }>(
    sql`SELECT status FROM issues WHERE id = ${issueId}`,
  );
  expect(row?.status).toBe('reopen');
  await judged('pass');
}

describe('a criterion fail reopened it and every criterion passes again', () => {
  it('names the claim door, with the exact call, on each refused move', async () => {
    await reopenedAllPassing();
    for (const to of ['awaiting_release', 'in_progress']) {
      const why = refusal(await move(to));
      expect(why.detail, `${to}: ${why.code}`).toContain(`PATCH /api/issues/${issueId}`);
      expect(why.detail).toContain('`lease`');
      expect(why.detail).toContain('awaiting_release');
      if (to !== 'in_progress') {
        expect(why.detail, `${to}: never tells the reader to repeat the refused move`).not.toMatch(
          /make the move|repeat the move/,
        );
        expect(why.detail).toContain(
          `/api/issues/${issueId}/transition { toStatus: "in_progress" }`,
        );
      }
    }
  });

  it('closes from reopen on those passes, nothing new having landed (ISS-2093 c10)', async () => {
    await reopenedAllPassing();
    const res = await move('closed');
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  });

  it('reaches awaiting_release by following the advice: claim, move to in_progress, then release', async () => {
    await reopenedAllPassing();
    const [session] = await rows<{ id: string }>(sql`
      WITH run AS (
        INSERT INTO pipeline_runs (project_id, kind, status, metadata)
        SELECT project_id, 'interactive', 'running', '{}'::jsonb FROM issues WHERE id = ${issueId}
        RETURNING id, project_id)
      INSERT INTO agent_sessions (project_id, user_id, pipeline_run_id, kind, status)
      SELECT run.project_id, ${ownerId}, run.id, 'chat', 'idle' FROM run RETURNING id`);
    const lease = {
      holder: String(session?.id),
      renewedAt: new Date().toISOString(),
      minutes: 60,
    };
    const claim = await api(token, 'PATCH', `/api/issues/${issueId}`, {
      sessionContext: { lease },
    });
    expect(claim.status, JSON.stringify(claim.body)).toBeLessThan(300);
    const working = await move('in_progress');
    expect(working.status, JSON.stringify(working.body)).toBeLessThan(300);
    await rows(sql`
      UPDATE issues SET merged_at = now(), merged_commit_sha = ${NEW} WHERE id = ${issueId}`);
    const landed = await releaseMove(issueId);
    expect(landed.status, JSON.stringify(landed.body)).toBeLessThan(300);
  });
});
