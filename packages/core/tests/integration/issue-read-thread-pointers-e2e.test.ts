/**
 * ISS-2429 (FB-1929): the issue read answered `comments: []` and `activity: []` whatever the issue
 * held, so a run read an issue with fifty comments as one with none. It now names how many of each
 * the issue holds and the route that lists them, and the count agrees with that route's own total.
 *
 * @direct-test-of packages/core/src/issues/thread-pointers.ts
 * @direct-test-of packages/core/src/issues/project-issue-routes.ts
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, settleOutbox, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestIssue,
  createTestProject,
  createTestUser,
  recordStatusMove,
  truncateAll,
} from '../helpers/factories.js';

let projectId: string;
let ownerId: string;
let token: string;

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
  const owner = await createTestUser({ verified: true });
  ownerId = owner.id;
  projectId = (await createTestProject(owner.id)).id;
  token = await userToken(owner.id);
});

const fresh = (seq: number) =>
  createTestIssue(projectId, ownerId, seq, { status: 'open', createdAt: new Date() });

describe('the issue read points at its thread and history (ISS-2429)', () => {
  it('names the comments and activity an issue holds and the routes that list them', async () => {
    const issue = await fresh(1);
    for (const body of ['first finding', 'second finding', 'third finding']) {
      const posted = await api(token, 'POST', `/api/issues/${issue.id}/comments`, { body });
      expect(posted.status).toBe(201);
    }
    await recordStatusMove(issue.id, ownerId, 'draft', 'open', new Date());

    const read = await api(token, 'GET', `/api/issues/${issue.id}`);
    expect(read.status).toBe(200);
    type Pointer = { total: number; route: string };
    const { comments, activity } = read.body as { comments: Pointer; activity: Pointer };
    expect(comments).toEqual({ total: 3, route: `/api/issues/${issue.id}/comments` });
    expect(activity.route).toBe(`/api/issues/${issue.id}/activity`);
    expect(activity.total).toBeGreaterThan(0);

    const listed = await api(token, 'GET', comments.route);
    expect(listed.body.total).toBe(comments.total);
    const history = await api(token, 'GET', `${activity.route}?limit=200`);
    expect((history.body.items as unknown[]).length).toBe(activity.total);
  });

  it('answers zero, never a list, for an issue with no comments and no history', async () => {
    const issue = await fresh(2);
    const read = await api(token, 'GET', `/api/issues/${issue.key}?projectId=${projectId}`);
    expect(read.body.comments).toEqual({ total: 0, route: `/api/issues/${issue.id}/comments` });
    expect(read.body.activity).toEqual({ total: 0, route: `/api/issues/${issue.id}/activity` });
  });
});
