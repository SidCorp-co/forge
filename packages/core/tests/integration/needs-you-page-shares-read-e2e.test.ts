// @direct-test-of packages/core/src/db/read-share.ts
// @direct-test-of packages/core/src/development/needs-you.ts
// @direct-test-of packages/core/src/middleware/read-memo.ts
// ISS-2304: a page's `/needs-you` and the shell's `/me/attention` each derived Needs you whole (forge-dev 152 and 206 statements).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import {
  createTestFeedback,
  createTestIssue,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

let app: Awaited<typeof import('../../src/index.js')>['app'];
let token: string;
let projectId: string;

const statementsOf = (timing: string) => Number(/db;dur=[\d.]+;desc="(\d+) quer/.exec(timing)?.[1]);

async function get(path: string): Promise<number> {
  const res = await app.request(path, { headers: { Authorization: `Bearer ${token}` } });
  expect(res.status).toBe(200);
  await res.text();
  return statementsOf(res.headers.get('Server-Timing') ?? '');
}

beforeAll(async () => {
  testEnv();
  ({ app } = await import('../../src/index.js'));
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  token = await signUserToken(ownerId);
  projectId = (await createTestProject(ownerId)).id;
  for (let i = 1; i <= 3; i++) {
    await createTestIssue(projectId, ownerId, i, { status: 'open', createdAt: new Date() });
    await createTestFeedback(projectId, ownerId, i);
  }
}, 120_000);

afterAll(closeWorld);

describe("a page's Needs you and the shell's attention read", () => {
  it("derive the project's Needs you once when asked at once", async () => {
    const needsYou = `/api/projects/${projectId}/needs-you`;
    await get(needsYou);
    await get('/api/me/attention');
    const alone = (await get(needsYou)) + (await get('/api/me/attention'));
    const [a, b] = await Promise.all([get(needsYou), get('/api/me/attention')]);
    const attentionOwn = await get('/api/me/attention');
    expect(a + b, `alone ${alone}, together ${a}+${b}`).toBeLessThan(alone - attentionOwn / 2);
  });
});
