// FB-1543: what a master's hold names is read as happened or not.
// @direct-test-of packages/core/src/masters/held-events-read.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser } from '../helpers/factories.js';

let projectId = '';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  projectId = (await createTestProject((await createTestUser({ verified: true })).id)).id;
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('heldEventsOf (FB-1543)', () => {
  it('reads a question, a case and a variable by what the hold names, and each one happening', async () => {
    const { heldEventsOf } = await import('../../src/masters/held-events-read.js');
    const question = randomUUID();
    const caseId = randomUUID();
    await db.execute(sql`
      INSERT INTO agent_questions (id, project_id, status, blocker_kind, steps)
      VALUES (${question}, ${projectId}, 'open', 'human', '[]'::jsonb)`);
    await db.execute(sql`
      INSERT INTO cases (id, project_id, title, opened_by_role, follow_up_at)
      VALUES (${caseId}, ${projectId}, 'credentials', 'master', '2026-12-27T03:00:00Z')`);
    const named = {
      question: [question.slice(0, 8)],
      case: [caseId.slice(0, 8)],
      variable: ['SID_SSO_CLIENT_ID', 'NOT_A_TABLE'],
      merge: [],
      branch: [],
    };
    const before = new Date('2026-12-26T16:00:00Z');
    expect(await heldEventsOf(projectId, named, before)).toEqual([
      { what: `question ${question.slice(0, 8)}`, state: 'open', open: true },
      { what: `case ${caseId.slice(0, 8)}`, state: 'due 2026-12-27 03:00Z', open: true },
      { what: 'variable SID_SSO_CLIENT_ID', state: 'not set', open: true },
      { what: 'variable NOT_A_TABLE', state: 'not set', open: true },
    ]);

    const answered = randomUUID();
    await db.execute(sql`
      INSERT INTO agent_questions (id, project_id, status, blocker_kind, steps)
      VALUES (${answered}, ${projectId}, 'answered', 'human', '[]'::jsonb)`);
    await db.execute(sql`
      INSERT INTO project_secrets (project_id, scope, name, value_enc)
      VALUES (${projectId}, 'var', 'sid-sso-client-id', ${Buffer.from('x')})`);
    await db.execute(sql`
      INSERT INTO project_variables (project_id, key, type, protected, secret_name, fingerprint)
      VALUES (${projectId}, 'SID_SSO_CLIENT_ID', 'secret', true, 'sid-sso-client-id', 'f')`);
    const after = await heldEventsOf(
      projectId,
      { ...named, question: [answered.slice(0, 8)] },
      new Date('2026-12-27T03:01:00Z'),
    );
    expect(after.map((e) => [e.what.split(' ')[0], e.open])).toEqual([
      ['question', false],
      ['case', false],
      ['variable', false],
      ['variable', true],
    ]);
    expect(
      await heldEventsOf(
        projectId,
        { question: ['deadbeef'], case: [], variable: [], merge: ['7'], branch: [] },
        before,
      ),
    ).toEqual([]);
  });
});
