// ISS-2095 c10: the steward's token could not reach the door its checkout tells it to report to.
// @direct-test-of packages/core/src/credentials/turn-credential.ts
// @direct-test-of packages/core/src/steward/credential.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ADMIN_EMAILS = 'operator@steward-door.test';
});

import {
  closeWorld,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser, rows } from '../helpers/factories.js';

let say: (
  who: 'operator' | 'steward',
  method: string,
  path: string,
  body?: unknown,
) => Promise<Reply>;
let stewardId = '';
let homeId = '';

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const operator = (await createTestUser({ email: 'operator@steward-door.test', verified: true }))
    .id;
  const ownerId = (await createTestUser({ verified: true })).id;
  const projectId = (await createTestProject(ownerId)).id;
  homeId = (await createTestProject(ownerId)).id;
  const { stewardAccountOf } = await import('../../src/steward/account.js');
  stewardId = await stewardAccountOf(projectId);
  const { mintStewardCredential } = await import('../../src/steward/credential.js');
  const steward = (
    await mintStewardCredential({ projectId, stewardId, acts: ['stuck_diagnosis'], ttlMs: 600_000 })
  ).token;
  await startQueue();
  say = requester(app, { operator: await signUserToken(operator), steward });
  const named = await say('operator', 'PATCH', '/api/admin/instance-settings', {
    baseRevision: 0,
    patch: { forgeHomeProjectId: homeId },
  });
  expect(named.status, JSON.stringify(named.json)).toBe(200);
}, 120_000);

afterAll(closeWorld);

describe('a steward reports a door that failed it (ISS-2095 c10)', () => {
  it('gets a feedback key back, and the item names the steward as its reporter', async () => {
    const res = await say('steward', 'POST', '/api/forge/feedback/doors', {
      verdict: 'did_not_help',
      door: 'support.member',
      what: 'The similar-feedback read failed after the triage was taken.',
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const key = (res.json as { feedback: { key: string } }).feedback.key;
    const [row] = await rows<{ reporter: string }>(sql`
      SELECT reported_by AS reporter FROM feedback
       WHERE project_id = ${homeId} AND fb_seq = ${Number(key.slice(3))}`);
    expect(row?.reporter).toBe(stewardId);
  });
});
