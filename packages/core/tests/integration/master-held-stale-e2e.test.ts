// ISS-2343 round 2: a board whose one row is held on a condition Forge reads gets no master session
// once that row has sat 12 hours; the 12-hour clock counts it again the moment what it waits on happens.
// @direct-test-of packages/core/src/issues/stale.ts
// @direct-test-of packages/core/src/masters/hold-watch.ts
// @direct-test-of packages/core/src/lib/held-by-decision.ts
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  closeWorld,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

type Who = 'owner' | 'box';
let say: (who: Who, method: string, path: string, body?: unknown) => Promise<Reply>;
let projectId = '';
let runnerId = '';
let held = { id: '', key: '' };
let question = '';
let ownerId = '';

const verdictFacts = {
  restarting: null,
  terminal: true,
  standing: 'proceed',
  pane: 'absent',
  capability: null,
  serversReadable: true,
  work: { poolWaits: false, jobPanes: 0 },
  conversation: { id: null, transcript: 'absent', elsewhere: 'none' },
  placement: null,
  holding: { kind: 'nothing' },
  turn: { kind: 'ended' },
  idle: {
    noWorkForSeconds: 0,
    pane: null,
    children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
  },
  limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
  nudge: { last: null, since: 'unreported' },
};

const askVerdict = async () =>
  ok(
    await say('box', 'POST', '/api/devices/me/master-session/verdict', {
      projectId,
      runnerId,
      facts: verdictFacts,
    }),
  );

const staleKeys = async (): Promise<string[]> =>
  (
    ok(await say('owner', 'GET', `/api/projects/${projectId}/issues/stale`)).items as Array<{
      key: string;
    }>
  ).map((i) => i.key);

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const { mintPat } = await import('../../src/credentials/pat.js');
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  const deviceId = await createTestDevice(ownerId);
  runnerId = await bindTestRunner(projectId, deviceId);
  say = requester(app, {
    owner: await signUserToken(ownerId),
    box: (
      await mintPat({
        permissions: ['*'],
        userId: ownerId,
        name: 'box',
        deviceId,
        projectIds: [projectId],
      })
    ).plaintext,
  }) as typeof say;
  question = randomUUID();
  await db.execute(sql`
    INSERT INTO agent_questions (id, project_id, status, blocker_kind, steps)
    VALUES (${question}, ${projectId}, 'open', 'machine', '[]'::jsonb)`);
  held = await createTestIssue(projectId, ownerId, 21, {
    status: 'open',
    createdAt: new Date(Date.now() - 13 * 3_600_000),
  });
  const decided = await say('owner', 'POST', `/api/issues/${held.id}/events`, {
    kind: 'decision',
    contract: 1,
    fields: [
      { key: 'decision', value: 'Hold the SSO work' },
      { key: 'why', value: 'the app refuses to start without its SSO client' },
      {
        key: 'until',
        value: `question ${question.slice(0, 8)} answered or variable SID_SSO_CLIENT_ID set`,
      },
    ],
  });
  expect(decided.status, JSON.stringify(decided.json)).toBeLessThan(300);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('a board held on a condition Forge reads, past 12 hours', () => {
  it('places no session and names no stale row while the question stays open', async () => {
    const answer = await askVerdict();
    expect(answer.work.owedLine, JSON.stringify(answer.work)).not.toContain('sat 12 hours');
    expect(answer.verdict).toMatchObject({ act: 'withhold', reason: 'nothing_owed' });
    expect(await staleKeys()).not.toContain(held.key);
  });

  it('counts the row stale and places a session once the question is answered', async () => {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('forge.kernel_txn', txid_current()::text, true)`);
      await tx.execute(sql`UPDATE agent_questions SET status = 'answered' WHERE id = ${question}`);
    });
    expect(await staleKeys()).toContain(held.key);
    const answer = await askVerdict();
    expect(answer.work.owedLine).toContain(held.key);
    expect(answer.verdict).toMatchObject({ act: 'place' });
  });
});

describe('a hold on a condition that names a date, as REQ-90 read (ISS-2096 c34)', () => {
  it('holds the row until that date, then the stale sweep lists it', async () => {
    const { staleIssuesOf } = await import('../../src/issues/stale.js');
    const awaited = await createTestIssue(projectId, ownerId, 31, {
      status: 'open',
      createdAt: new Date(),
    });
    const dated = await createTestIssue(projectId, ownerId, 32, {
      status: 'open',
      createdAt: new Date(Date.now() - 13 * 3_600_000),
    });
    const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const decided = await say('owner', 'POST', `/api/issues/${dated.id}/events`, {
      kind: 'decision',
      contract: 1,
      fields: [
        { key: 'decision', value: 'Hold the export' },
        { key: 'why', value: 'it builds on the awaited issue' },
        { key: 'until', value: `issue ${awaited.key} live, or ${day}, whichever comes first` },
      ],
    });
    expect(decided.status, JSON.stringify(decided.json)).toBeLessThan(300);
    const keys = async (at: Date) => (await staleIssuesOf(projectId, at)).map((i) => i.key);
    expect(await keys(new Date())).not.toContain(dated.key);
    expect(await keys(new Date(Date.parse(day) + 3_600_000))).toContain(dated.key);
  });
});
