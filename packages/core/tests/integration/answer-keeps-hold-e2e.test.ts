/**
 * ISS-2406 c7 (FB-1888): the answer to a question on a requirement is recorded on it as a decision
 * (JU-6); where a dated decision already holds the requirement (whose standing names the master, its project bound to a runner) off its owed work, the
 * answer keeps that hold until its date, and on a requirement with no hold it gives none. Replays
 * REQ-172: a hold dated two days on, then question 632735b3 answered `none`.
 *
 * @direct-test-of packages/core/src/questions/answer-decision.ts
 * @direct-test-of packages/core/src/requirements/standing-facts.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { askQuestion } from '../../src/questions/index.js';
import { masterStandingsOwed } from '../../src/standing/index.js';
import {
  closeWorld,
  ok,
  type Reply,
  requester,
  settleOutbox,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestRequirement,
  createTestUser,
} from '../helpers/factories.js';

let world = { projectId: '', ownerId: '' };
let say: (method: string, path: string, body?: unknown) => Promise<Reply>;
let app: Parameters<typeof requester>[0];
let signUserToken: (userId: string) => Promise<string>;

beforeAll(async () => {
  testEnv();
  ({ app } = await import('../../src/index.js'));
  ({ signUserToken } = await import('../../src/credentials/jwt.js'));
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await settleOutbox();
  const ownerId = (await createTestUser({ verified: true })).id;
  const projectId = (await createTestProject(ownerId)).id;
  await bindTestRunner(projectId, await createTestDevice(ownerId));
  world = { projectId, ownerId };
  const as = requester(app, { owner: await signUserToken(ownerId) });
  say = (method, path, body) => as('owner', method, path, body);
});

/** An agent's draft requirement owner-held by the project's owner: its standing waits on the Master. */
async function agentDraft(): Promise<{ id: string; key: string }> {
  const req = await createTestRequirement(world.projectId, 1, 'Sessions register with their run');
  const agent = (await createTestUser({ kind: 'agent' })).id;
  await db.execute(sql`UPDATE requirements SET owner_id = ${world.ownerId} WHERE id = ${req.id}`);
  await db.execute(sql`
    INSERT INTO requirement_revisions (requirement_id, revision, spec, author_id, author_agency)
    VALUES (${req.id}, 1, '{}'::jsonb, ${agent}, 'agent')
  `);
  return req;
}

/** The keys of the items the master owes an act on, as its pass reads them. */
const owed = async () =>
  (await masterStandingsOwed(world.projectId)).acts.map((a) => `${a.subject.key}: ${a.act}`);

/** The REQ-172 question, round 1 of two options, asked of requirement `id` and answered `none`. */
async function answeredNone(requirementId: string): Promise<void> {
  const option = (id: string, label: string) => ({
    id,
    label,
    authority: 'writer' as const,
    bindsTo: 'project' as const,
    executedBy: 'agent' as const,
  });
  const q = await askQuestion({
    id: randomUUID(),
    projectId: world.projectId,
    requirementId,
    prompt: 'The requirement names no workflow. Should it have its own, or remain outside one?',
    blockerKind: 'human',
    answer: {
      shape: 'choice',
      recommendedOptionId: 'none',
      options: [
        option('own', 'Its own workflow'),
        option('none', 'Keep the agreed checks without linking a workflow.'),
      ],
    },
  });
  ok(await say('POST', `/api/questions/${q.id}/answer`, { round: 1, optionId: 'none' }));
}

const decisionsOn = (id: string) =>
  db.execute(sql`
    SELECT decision FROM comments WHERE requirement_id = ${id} AND intent = 'decision'
     ORDER BY created_at`) as unknown as Promise<
    Array<{ decision: { decision?: string; reversedWhen?: string } }>
  >;

describe('an answer on a held requirement keeps its dated hold (ISS-2406 c7, FB-1888)', () => {
  it('the REQ-172 replay: held by a date, then answered `none`, stays off the owed work with no second hold', async () => {
    const { id, key } = await agentDraft();
    expect(await owed()).toEqual([`${key}: propose or drop r1`]);
    const until = new Date(Date.now() + 2 * 86_400_000).toISOString();
    ok(
      await say('POST', `/api/projects/${world.projectId}/requirements/${key}/comments`, {
        intent: 'decision',
        decision: {
          decision: 'It waits for a runner-scope builder slot.',
          reason: 'Three scope builders hold the project slots now.',
          reversedWhen: until,
        },
      }),
      201,
    );
    expect(await owed()).toEqual([]);

    await answeredNone(id);
    expect(await owed()).toEqual([]);
    const written = await decisionsOn(id);
    expect(written).toHaveLength(2);
    expect(written[1]?.decision.decision).toBe(
      'Keep the agreed checks without linking a workflow.',
    );
    expect(written[1]?.decision.reversedWhen).toBe(until);
  });

  it('an answer on a requirement with no hold gives it none (boundary)', async () => {
    const { id, key } = await agentDraft();
    await answeredNone(id);
    expect(await owed()).toEqual([`${key}: propose or drop r1`]);
    const [answered] = await decisionsOn(id);
    expect(answered?.decision.decision).toBe('Keep the agreed checks without linking a workflow.');
    expect(answered?.decision.reversedWhen).toBeUndefined();
  });
});
