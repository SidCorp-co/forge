// The owed read answers from the verdict's keep, composing again only after an owed-changing write (ISS-2304 r13).
// @direct-test-of packages/core/src/masters/owed-cache.ts
// @direct-test-of packages/core/src/masters/owed-read.ts
// @direct-test-of packages/core/src/masters/owed-written.ts

import { appendFileSync } from 'node:fs';
import { recordAction } from '@forge/contracts/record-events';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { bindTestRunner, createTestDevice, createTestUser } from '../helpers/factories.js';
import { seedAtScale } from '../helpers/scale-world.js';

vi.unmock('../../src/masters/owed-cache.js');

let token: string;
let ownerId: string;
let projectId: string;
let app: Awaited<typeof import('../../src/index.js')>['app'];

/** Statements a kept answer may send: auth, the box, the write read, the line's own reads and the withheld issues. */
const KEPT_STATEMENTS = 20;

async function owed() {
  const started = performance.now();
  const res = await app.request(`/api/projects/${projectId}/masters/owed`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = (await res.json()) as { composedAt: string; generatedAt: string };
  const timing = res.headers.get('Server-Timing') ?? '';
  const statements = Number(/desc="(\d+) quer/.exec(timing)?.[1] ?? Number.NaN);
  const ms = Math.round(performance.now() - started);
  if (process.env.OWED_SCALE_OUT)
    appendFileSync(process.env.OWED_SCALE_OUT, `owed: ${statements} statements, ${ms} ms\n`);
  expect(res.status, JSON.stringify(body).slice(0, 400)).toBe(200);
  return { statements, ms, body };
}

beforeAll(async () => {
  testEnv();
  ({ app } = await import('../../src/index.js'));
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  ownerId = (await createTestUser({ verified: true })).id;
  token = await signUserToken(ownerId);
  projectId = await seedAtScale(ownerId, {
    requirements: 20,
    criteriaPerRequirement: 3,
    issues: 200,
    criteriaPerIssue: 2,
    verdictsPerCriterion: 1,
    releases: 20,
    feedback: 30,
    activityPerIssue: 2,
    open: 80,
    live: true,
    states: true,
  });
  await bindTestRunner(projectId, await createTestDevice(ownerId));
}, 600_000);

afterAll(closeWorld);

describe('the owed read from the kept composition', () => {
  it('composes on the first read, answers the second from the keep, and composes again after a decision', async () => {
    const first = await owed();
    expect(first.statements).toBeGreaterThan(KEPT_STATEMENTS * 3);
    const second = await owed();
    expect(second.statements).toBeLessThanOrEqual(KEPT_STATEMENTS);
    expect(second.body.composedAt).toBe(first.body.composedAt);
    expect(Date.parse(second.body.generatedAt)).toBeGreaterThan(Date.parse(second.body.composedAt));

    const [issue] = (await db.execute(
      sql`SELECT id FROM issues WHERE project_id = ${projectId}::uuid LIMIT 1`,
    )) as unknown as Array<{ id: string }>;
    await db.execute(sql`
      INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload)
      VALUES (${issue?.id}::uuid, 'user', ${ownerId}::uuid, 'agent', ${recordAction('decision')}, '{}'::jsonb)`);
    const after = await owed();
    expect(after.statements).toBeGreaterThan(KEPT_STATEMENTS * 3);
    expect(Date.parse(after.body.composedAt)).toBeGreaterThan(Date.parse(first.body.composedAt));
  }, 300_000);
});
