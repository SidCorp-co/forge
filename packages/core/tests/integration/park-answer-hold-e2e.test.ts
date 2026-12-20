/**
 * What an answer does to a park, and how the standings read a park a decision holds: an answer that
 * does not satisfy a resource park keeps it parked (ISS-1756), and a wait a dated decision holds reads
 * held, never queued on the master (ISS-1751).
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  closeWorld,
  type Doc,
  ok,
  type Reply,
  requester,
  settleOutbox,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

let projectId: string;
let ownerId: string;
let say: (who: 'owner' | 'master', method: string, path: string, body?: Doc) => Promise<Reply>;

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const { mintPat } = await import('../../src/credentials/pat.js');
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  const agent = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(projectId, agent, 'member');
  say = requester(app, {
    owner: await signUserToken(ownerId),
    master: (
      await mintPat({ permissions: ['*'], userId: agent, name: 'master', projectIds: [projectId] })
    ).plaintext,
  });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await settleOutbox();
});

let seq = 200;
/** An issue planted at a status under the kernel's flag; its key is `ISS-<seq>`. */
async function plantIssue(
  status: string,
  project = projectId,
): Promise<{ id: string; key: string }> {
  const id = randomUUID();
  seq += 1;
  const { db } = await import('../../src/db/client.js');
  const { withKernelMarker } = await import('../../src/db/kernel-marker.js');
  await withKernelMarker(db, (tx) =>
    tx.execute(sql`
      INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id)
      VALUES (${id}, ${project}, ${seq}, ${`planted ${status}`}, ${status}, ${ownerId})
    `),
  );
  return { id, key: `ISS-${seq}` };
}

type Step = { hold?: Doc; resume?: Doc; answeredAt?: string };
const questionsOn = (issueId: string) =>
  rows<{ id: string; status: string; step: Step }>(sql`
    SELECT id, status, steps -> -1 AS step FROM agent_questions
     WHERE issue_id = ${issueId} ORDER BY created_at, id
  `);
const statusOf = async (issueId: string) =>
  ok(await say('owner', 'GET', `/api/issues/${issueId}`)).status as string;

/** The master parks an open issue on a question only a person answers; its question's id. */
async function parked(): Promise<{ id: string; key: string; questionId: string }> {
  const issue = await plantIssue('open');
  ok(
    await say('master', 'POST', `/api/issues/${issue.id}/transition`, {
      toStatus: 'needs_info',
      reason: 'which of the two flows ships first?',
      waitingKind: 'needs_decision',
      needs: 'the owner names the flow that ships first',
    }),
  );
  const [question] = await questionsOn(issue.id);
  if (!question) throw new Error('the park minted no question');
  return { ...issue, questionId: question.id };
}

const answer = (questionId: string, body: Doc = {}) =>
  say('owner', 'POST', `/api/questions/${questionId}/answer`, {
    text: 'the intake flow ships first',
    round: 1,
    ...body,
  });

const standingOf = (key: string) =>
  say('owner', 'GET', `/api/projects/${projectId}/issues/standing/${key}`);

/** The master parks an open issue at `needs_resource` for a resource it must obtain; its question's id. */
async function parkedOnResource(): Promise<{ id: string; key: string; questionId: string }> {
  const issue = await plantIssue('open');
  ok(
    await say('master', 'POST', `/api/issues/${issue.id}/transition`, {
      toStatus: 'needs_info',
      reason: 'needs a read-only production role',
      waitingKind: 'needs_resource',
      needs: 'a read-only production role from the host',
    }),
  );
  const [question] = await questionsOn(issue.id);
  if (!question) throw new Error('the park minted no question');
  return { ...issue, questionId: question.id };
}

// ISS-1756 (L-333): an answer that does not satisfy what the park waits on keeps it parked, and one
// that does returns it. The kernel reads no wording of an answer, so what tells the two apart is the
// `stillWaits` the answer carries: planted both ways on one kind of park (sid-desk ISS-37, ISS-38, ISS-39).
describe('an answer keeps a resource park parked unless it satisfies it (ISS-1756)', () => {
  const missing = { text: 'the role is still missing' };

  it('an answer saying the resource is still missing keeps the park at needs_info and off the ready queue', async () => {
    const issue = await parkedOnResource();
    const kept = await say('master', 'POST', `/api/questions/${issue.questionId}/answer`, {
      ...missing,
      round: 1,
      stillWaits: { reason: 'the read-only role is not granted yet', waitsOn: 'master' },
    });
    ok(kept);
    await settleOutbox();
    expect(await statusOf(issue.id)).toBe('needs_info');
    const standing = ok(await standingOf(issue.key));
    expect(standing.standing.attentionGroup).not.toBe('queued');
  });

  it('an answer that supplies it returns the park to open', async () => {
    const issue = await parkedOnResource();
    ok(
      await say('master', 'POST', `/api/questions/${issue.questionId}/answer`, {
        text: 'the role is granted, user ro_prod',
        round: 1,
      }),
    );
    await settleOutbox();
    expect(await statusOf(issue.id)).toBe('open');
  });
});

// ISS-1751 (FB-1057): a parked, answered issue a dated decision holds reads held on the project's
// standings, as the master's pass line lists it, never queued on the master with a due date running.
describe('a wait a dated decision holds reads held on the standings (ISS-1751)', () => {
  const decide = (issueId: string, until: string) =>
    say('master', 'POST', `/api/issues/${issueId}/events`, {
      kind: 'decision',
      contract: 1,
      fields: [
        { key: 'decision', value: 'hold the issue until the host grants the role' },
        { key: 'why', value: 'the host promised the role for that day' },
        { key: 'until', value: until },
      ],
    });

  it('names the decision and its date, sets no due date, and a past date reads as before', async () => {
    const issue = await parked();
    ok(
      await answer(issue.questionId, {
        stillWaits: { reason: 'the host has not granted the role', waitsOn: 'master' },
      }),
    );
    await settleOutbox();
    const before = ok(await standingOf(issue.key)).standing;
    expect(before.waitingOn.rule).not.toContain('a decision holds it');

    const future = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    ok(await decide(issue.id, future), 201);
    const held = ok(await standingOf(issue.key)).standing;
    expect(held.attentionGroup).toBe('paused');
    expect(held.waitingOn.rule).toContain(`a decision holds it until ${future}`);
    expect(held.times.dueAt).toBeNull();

    const lapsed = await parked();
    ok(await answer(lapsed.questionId, { stillWaits: { reason: 'waits', waitsOn: 'master' } }));
    await settleOutbox();
    ok(await decide(lapsed.id, '2020-01-01'), 201);
    const past = ok(await standingOf(lapsed.key)).standing;
    expect(past.waitingOn.rule).not.toContain('a decision holds it');
  });
});
