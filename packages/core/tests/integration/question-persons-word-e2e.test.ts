// @direct-test-of packages/core/src/questions/answer.ts
// @direct-test-of packages/core/src/questions/answer-input.ts
// @direct-test-of packages/core/src/questions/needs-you-read.ts
// @direct-test-of packages/core/src/questions/answer-door.ts
// @direct-test-of packages/core/src/questions/answer-decision.ts
// @direct-test-of packages/core/src/questions/owed.ts
// ISS-2282: only a named person settles their product question, in their words, and is named for it.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { api } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestFeedback,
  createTestIssue,
  createTestProject,
  createTestRequirement,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { declareControls } from '../helpers/project-controls.js';
import { seedProjectDocument } from '../helpers/release-world.js';

type Json = Record<string, unknown>;

let projectId = '';
let ownerId = '';
let agentId = '';
let seq = 300;
const tok = { owner: '', agent: '' };

beforeAll(async () => {
  testEnv();
  await startQueue();
}, 120_000);
afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'owner');
  await rows(sql`UPDATE users SET display_name = 'tungdd' WHERE id = ${ownerId}`);
  agentId = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(projectId, agentId, 'admin');
  const mint = async (userId: string, name: string) =>
    (await mintPat({ userId, name, projectIds: [projectId], permissions: ['*'] })).plaintext;
  tok.owner = await mint(ownerId, 'owner-cli');
  tok.agent = await mint(agentId, 'agent-own');
  await seedProjectDocument(projectId, agentId, {
    environments: {},
    extra: { productDecider: { userId: ownerId } },
  });
  await declareControls(projectId, ownerId, { gates: { profile: 'standard' } });
});

const options = [
  { id: 'two', label: 'Two domains', authority: 'writer', bindsTo: 'project', executedBy: 'agent' },
  { id: 'one', label: 'One domain', authority: 'writer', bindsTo: 'project', executedBy: 'agent' },
];

async function ask(extra: Json, token = tok.agent): Promise<string> {
  const res = await api(token, 'POST', '/api/questions', {
    projectId,
    blockerKind: 'human',
    prompt: `How many domains does the mail service get? ${++seq}`,
    options,
    recommendedOptionId: 'two',
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body as { id: string }).id;
}

const answer = (token: string, questionId: string, body: Json) =>
  api(token, 'POST', `/api/questions/${questionId}/answer`, { round: 1, ...body });

const statusOf = async (id: string) =>
  (await rows<{ status: string }>(sql`SELECT status FROM agent_questions WHERE id = ${id}`))[0]
    ?.status;

const decisionsOn = async (column: 'requirement_id' | 'feedback_id', id: string) =>
  JSON.stringify(
    await rows(sql`SELECT * FROM comments WHERE ${sql.raw(column)} = ${id} ORDER BY created_at`),
  );

async function recordedDecision(questionId: string, attachTo: string, value: string) {
  const res = await api(tok.owner, 'POST', `/api/projects/${projectId}/support/room-decisions`, {
    key: `words-${++seq}`,
    value,
    attachTo,
    by: 'tungdd',
    message: 'GENERAL/abc123',
    question: questionId,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body as { decision: { id: string } }).decision.id;
}

describe('a product question put to a named person is not an agent’s to decide (ISS-2282 c45)', () => {
  it('refuses the asking agent’s own answer with a note, leaves it open and writes nothing on the requirement', async () => {
    const req = await createTestRequirement(projectId, ++seq, 'mail domains');
    const q = await ask({ product: true, about: { requirement: req.key } });
    const res = await answer(tok.agent, q, { optionId: 'two', note: 'it reads best' });
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(res.body.code).toBe('QUESTION_OWED_BY_PERSON');
    expect(JSON.stringify(res.body)).toContain('source: { decision');
    expect(await statusOf(q)).toBe('open');
    expect(await decisionsOn('requirement_id', req.id)).toBe('[]');
  });

  it('holds the same for a question re-routed to the decider, at the MCP door', async () => {
    const issue = await createTestIssue(projectId, ownerId, ++seq, {
      status: 'open',
      createdAt: new Date(),
    });
    const q = await ask({ issueId: issue.id, serious: false, blockerKind: 'human' }, tok.owner);
    const routed = await api(tok.owner, 'POST', `/api/questions/${q}/product-decider`);
    expect(routed.status, JSON.stringify(routed.body)).toBe(200);
    const res = await api(
      tok.agent,
      'POST',
      '/mcp',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'forge_questions',
          arguments: {
            action: 'answer',
            projectId,
            questionId: q,
            round: 1,
            optionId: 'two',
            note: 'n',
          },
        },
      },
      { accept: 'application/json, text/event-stream' },
    );
    expect(JSON.stringify(res.body)).toContain('QUESTION_OWED_BY_PERSON');
    expect(await statusOf(q)).toBe('open');
  });

  it('takes the person’s own answer, and an agent’s answer to a question put to nobody named', async () => {
    const q = await ask({
      product: true,
      about: { requirement: (await createTestRequirement(projectId, ++seq, 'mail domains')).key },
    });
    expect((await answer(tok.owner, q, { optionId: 'one' })).status).toBe(200);
    const issue = await createTestIssue(projectId, ownerId, ++seq, {
      status: 'open',
      createdAt: new Date(),
    });
    const unnamed = await ask({ issueId: issue.id }, tok.owner);
    const res = await answer(tok.agent, unnamed, { optionId: 'two', note: 'reversible' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });
});

describe('a decision written from an agent’s answer says who decided it (ISS-2282 c46)', () => {
  it('says an agent decided it and why, on a requirement and on a feedback item', async () => {
    const issue = await createTestIssue(projectId, ownerId, ++seq, {
      status: 'open',
      createdAt: new Date(),
    });
    const req = await createTestRequirement(projectId, ++seq, 'mail domains');
    const onReq = await ask({ issueId: issue.id, about: { requirement: req.key } }, tok.owner);
    await answer(tok.agent, onReq, { optionId: 'two', note: 'the DNS is already split' });
    const fb = await createTestFeedback(projectId, ownerId, ++seq, [issue.id]);
    const onFb = await ask({ issueId: issue.id, about: { feedback: fb } }, tok.owner);
    await answer(tok.agent, onFb, { optionId: 'one', note: 'one certificate is enough' });
    const [item] = await rows<{ id: string }>(
      sql`SELECT about ->> 'feedbackId' AS id FROM agent_questions WHERE id = ${onFb}`,
    );
    const onRequirement = await decisionsOn('requirement_id', req.id);
    expect(onRequirement).toContain('Decided by an agent');
    expect(onRequirement).toContain('the DNS is already split');
    const onFeedback = await decisionsOn('feedback_id', item?.id as string);
    expect(onFeedback).toContain('Decided by an agent');
    expect(onFeedback).toContain('one certificate is enough');
  });

  it('names the person as the decider where the agent carries their recorded decision', async () => {
    const req = await createTestRequirement(projectId, ++seq, 'mail domains');
    const q = await ask({ product: true, about: { requirement: req.key } });
    const decision = await recordedDecision(q, req.key, 'Two domains');
    const res = await answer(tok.agent, q, { optionId: 'two', source: { decision } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const written = await decisionsOn('requirement_id', req.id);
    expect(written).toContain('Decided by tungdd');
    expect(written).not.toContain('Decided by an agent');
  });
});

describe('a choice round takes the decider’s own words, outside its options (ISS-2282 c5, c7, c8)', () => {
  async function productQuestion() {
    const req = await createTestRequirement(projectId, ++seq, 'mail domains');
    const q = await ask({ product: true, about: { requirement: req.key } });
    return { req, q };
  }

  it('settles with the recorded words, choosing no option, and shows them where the answer is read', async () => {
    const { req, q } = await productQuestion();
    const decision = await recordedDecision(q, req.key, 'email');
    const res = await answer(tok.agent, q, { text: 'email', source: { decision } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [row] = await rows<{ step: Json }>(
      sql`SELECT steps -> -1 AS step FROM agent_questions WHERE id = ${q}`,
    );
    expect(row?.step).toMatchObject({ answerText: 'email', source: { by: 'tungdd' } });
    expect(row?.step).not.toHaveProperty('chosenOptionId');
    expect(await decisionsOn('requirement_id', req.id)).toContain('email');
    const { answerOf } = await import('../../src/questions/read.js');
    expect(await answerOf(q)).toMatchObject({ optionId: null, text: 'email' });
  });

  it('refuses words with no decision, or words other than the recorded ones, naming what settles it', async () => {
    const { req, q } = await productQuestion();
    const bare = await answer(tok.owner, q, { text: 'email' });
    expect(bare.body.code).toBe('QUESTION_ANSWER_WRONG_SHAPE');
    expect(JSON.stringify(bare.body)).toContain('source: { decision }');
    const decision = await recordedDecision(q, req.key, 'email');
    const other = await answer(tok.agent, q, { text: 'sms', source: { decision } });
    expect(other.body.code).toBe('QUESTION_ANSWER_WRONG_SHAPE');
    expect(JSON.stringify(other.body)).toContain('\\"email\\"');
    expect(await statusOf(q)).toBe('open');
  });
});

// ISS-2174 (ISS-2395 c1): the Approvals page's Decline on a choice round, through the door it posts to
describe('a person declines a choice round, saying why', () => {
  type Answer = { id: string; path: string; body: Json; declines: boolean; needsReason: boolean };
  const declineOf = async (q: string): Promise<Answer | undefined> => {
    const read = await api(tok.owner, 'GET', `/api/projects/${projectId}/needs-you/decisions`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const d = (read.body.decisions as { id: string; answers: Answer[] }[]).find(
      (x) => x.id === `question:${q}`,
    );
    return d?.answers.find((a) => a.declines);
  };

  it('records the decline the read offers, with the reason as typed, and answers none of its options', async () => {
    const issue = await createTestIssue(projectId, ownerId, ++seq, {
      status: 'open',
      createdAt: new Date(),
    });
    const q = await ask({ issueId: issue.id }, tok.owner);
    const decline = await declineOf(q);
    expect(decline).toMatchObject({ id: 'decline', needsReason: true });
    const why = 'Neither: the mail service is moving to the parent company.';
    const res = await api(tok.owner, 'POST', decline?.path ?? '', { ...decline?.body, text: why });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [row] = await rows<{ status: string; step: Json }>(
      sql`SELECT status, steps -> -1 AS step FROM agent_questions WHERE id = ${q}`,
    );
    expect(row).toMatchObject({ status: 'answered', step: { declined: true, answerText: why } });
    expect(row?.step).not.toHaveProperty('chosenOptionId');
    const { answerOf } = await import('../../src/questions/read.js');
    expect(await answerOf(q)).toMatchObject({
      optionId: null,
      declined: true,
      text: `Declined: ${why}`,
    });
  });

  it('refuses a decline with no reason, or naming an option, by name, and leaves the question open', async () => {
    const issue = await createTestIssue(projectId, ownerId, ++seq, {
      status: 'open',
      createdAt: new Date(),
    });
    const q = await ask({ issueId: issue.id }, tok.owner);
    const bare = await answer(tok.owner, q, { decline: true });
    expect(bare.status, JSON.stringify(bare.body)).toBe(422);
    expect(bare.body.code).toBe('QUESTION_DECLINE_NEEDS_REASON');
    const blank = await answer(tok.owner, q, { decline: true, text: '   ' });
    expect(blank.body.code).toBe('QUESTION_DECLINE_NEEDS_REASON');
    const both = await answer(tok.owner, q, { decline: true, optionId: 'one', text: 'no' });
    expect(both.status).toBe(400);
    expect(JSON.stringify(both.body)).toContain('a decline answers none of the options');
    expect(await statusOf(q)).toBe('open');
  });
});
