// @direct-test-of packages/core/src/questions/answer-source.ts
// @direct-test-of packages/core/src/questions/answer-door.ts
// @direct-test-of packages/core/src/support/room-decisions.ts
/**
 * ISS-1985 (FB-1208): a question that is a person's (serious on a strict project) whose answer the
 * person already gave on the record in a room is settled by the item's master carrying that decision:
 * `source: { decision }` beside the answer. Without the source the master is refused by name; a source
 * that is unknown, recorded on another item or replaced is refused by name; the answer records which
 * decision it carried and who decided it. Against real Postgres, over REST and `/mcp`.
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { askQuestion } from '../../src/questions/index.js';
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

type Json = Record<string, unknown>;

let projectId = '';
let ownerId = '';
let agentId = '';
let seq = 100;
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
  await declareControls(projectId, ownerId, { gates: { profile: 'strict' } });
});

const issueNew = () =>
  createTestIssue(projectId, ownerId, ++seq, { status: 'open', createdAt: new Date() });

/** A serious question a person owes, parked on the issue. */
async function personsQuestion(
  issueId: string,
  prompt = 'Is the default required?',
): Promise<string> {
  const id = randomUUID();
  await askQuestion({
    id,
    projectId,
    issueId,
    askedBy: ownerId,
    prompt,
    blockerKind: 'human',
    serious: true,
    answer: { shape: 'free_text', needed: 'yes or no', recommended: 'no' },
  });
  return id;
}

const decide = async (
  attachTo: string | undefined,
  key = 'default-required',
  extra: Json = {},
  token = tok.owner,
) => {
  const res = await api(token, 'POST', `/api/projects/${projectId}/support/room-decisions`, {
    attachTo,
    key,
    value: 'not required',
    by: 'tungdd',
    message: 'GENERAL/abc123',
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body as { decision: { id: string } }).decision.id;
};

const answer = (token: string, questionId: string, body: Json) =>
  api(token, 'POST', `/api/questions/${questionId}/answer`, { round: 1, ...body });

async function stored(questionId: string) {
  const [row] = await rows<{ status: string; steps: Json[] }>(
    sql`SELECT status, steps FROM agent_questions WHERE id = ${questionId}`,
  );
  return { status: row?.status, round: row?.steps.at(-1) ?? {} };
}

describe('a person’s question whose answer is on the record', () => {
  it('is refused by name without a source, and the refusal says which source settles it', async () => {
    const issue = await issueNew();
    const q = await personsQuestion(issue.id);
    const res = await answer(tok.agent, q, { text: 'no', note: 'tungdd said so' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('QUESTION_OWED_BY_PERSON');
    expect(JSON.stringify(res.body)).toContain('source: { decision');
    expect((await stored(q)).status).toBe('open');
  });

  it('settles with the decision recorded on its issue, recording the source and who wrote it', async () => {
    const issue = await issueNew();
    const q = await personsQuestion(issue.id);
    const decision = await decide(issue.key, 'default-required', { question: q });
    const res = await answer(tok.agent, q, { text: 'no', source: { decision } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const done = await stored(q);
    expect(done.status).toBe('answered');
    expect(done.round).toMatchObject({
      answerText: 'no',
      answeredBy: agentId,
      source: { id: decision, key: 'default-required', by: 'tungdd', message: 'GENERAL/abc123' },
    });
    const [move] = await rows<{ actor_agency: string }>(
      sql`SELECT actor_agency FROM kernel_transitions WHERE entity_id = ${q} AND to_status = 'answered'`,
    );
    expect(move?.actor_agency).toBe('agent');
    const record = JSON.stringify(
      await rows(sql`SELECT payload FROM activity_log WHERE issue_id = ${issue.id}`),
    );
    expect(record).toContain(`room decision default-required (${decision}), decided by tungdd`);
  });

  it('settles with a decision recorded on the feedback routed to its issue, at the MCP door too', async () => {
    const issue = await issueNew();
    const fb = await createTestFeedback(projectId, ownerId, ++seq, [issue.id]);
    const q = await personsQuestion(issue.id);
    const decision = await decide(fb, 'default-required', { question: q });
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
            text: 'no',
            source: { decision },
          },
        },
      },
      { accept: 'application/json, text/event-stream' },
    );
    const result = res.body.result as { isError?: boolean; content: { text: string }[] };
    expect(result.isError === true, result.content[0]?.text).toBe(false);
    expect((await stored(q)).status).toBe('answered');
  });

  it('refuses a source that is unknown, on another item, or replaced, each by name, leaving it open', async () => {
    const issue = await issueNew();
    const other = await issueNew();
    const q = await personsQuestion(issue.id);
    const unknown = await answer(tok.agent, q, { text: 'no', source: { decision: randomUUID() } });
    expect(unknown.status).toBe(422);
    expect(unknown.body.code).toBe('QUESTION_SOURCE_UNKNOWN');

    const elsewhere = await answer(tok.agent, q, {
      text: 'no',
      source: { decision: await decide(other.key, 'default-required', { question: q }) },
    });
    expect(elsewhere.body.code).toBe('QUESTION_SOURCE_ELSEWHERE');

    const first = await decide(issue.key, 'tour-flag', { question: q });
    await decide(issue.key, 'tour-flag', {
      question: q,
      value: 'required',
      supersedes: first,
      changed: 'he reconsidered',
    });
    const replaced = await answer(tok.agent, q, { text: 'no', source: { decision: first } });
    expect(replaced.body.code).toBe('QUESTION_SOURCE_SUPERSEDED');
    expect((await stored(q)).status).toBe('open');
  });
});

describe('a person’s question whose cited decision is not the person’s or not about it', () => {
  it('refuses a decision no person made, planted as the judge did: an agent recording under an invented name', async () => {
    const issue = await issueNew();
    const q = await personsQuestion(issue.id);
    const invented = await decide(
      issue.key,
      'size',
      { by: 'Judge Scratch Person', question: q },
      tok.agent,
    );
    const res = await answer(tok.agent, q, { text: 'large', source: { decision: invented } });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('QUESTION_SOURCE_NOT_PERSON');
    expect(JSON.stringify(res.body)).toContain('human member');
    expect((await stored(q)).status).toBe('open');
    // the agent's own name is no person either
    await rows(sql`UPDATE users SET display_name = 'box-agent' WHERE id = ${agentId}`);
    const asAgent = await decide(issue.key, 'size2', { by: 'box-agent', question: q }, tok.agent);
    const again = await answer(tok.agent, q, { text: 'large', source: { decision: asAgent } });
    expect(again.body.code).toBe('QUESTION_SOURCE_NOT_PERSON');
  });

  it('settles with a decision recorded under the owner’s email or its local part where the account has no display name', async () => {
    await rows(sql`UPDATE users SET display_name = NULL WHERE id = ${ownerId}`);
    const [owner] = await rows<{ email: string }>(
      sql`SELECT email FROM users WHERE id = ${ownerId}`,
    );
    const email = String(owner?.email);
    for (const by of [email.split('@')[0] as string, email.toUpperCase()]) {
      const issue = await issueNew();
      const q = await personsQuestion(issue.id);
      const d = await decide(issue.key, 'size', { by, question: q });
      const res = await answer(tok.agent, q, { text: 'large', source: { decision: d } });
      expect(res.status, `${by}: ${JSON.stringify(res.body)}`).toBe(200);
      expect((await stored(q)).status).not.toBe('open');
    }
    // an agent account bearing the same local part is still no person
    const issue = await issueNew();
    const q = await personsQuestion(issue.id);
    await rows(sql`UPDATE users SET email = 'owner-twin@agents.test' WHERE id = ${agentId}`);
    const asAgent = await decide(issue.key, 'size', { by: 'owner-twin', question: q }, tok.agent);
    const refused = await answer(tok.agent, q, { text: 'large', source: { decision: asAgent } });
    expect(refused.body.code).toBe('QUESTION_SOURCE_NOT_PERSON');
  });

  it('refuses the owner’s decision about another subject, though on the same item, naming how to record it', async () => {
    const issue = await issueNew();
    const q = await personsQuestion(issue.id);
    const colour = await decide(issue.key, 'colour', { value: 'blue' });
    const res = await answer(tok.agent, q, { text: 'large', source: { decision: colour } });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('QUESTION_SOURCE_NOT_ABOUT');
    expect(JSON.stringify(res.body)).toContain(`question: ${q}`);
    const otherQ = await personsQuestion(issue.id, 'How large is the tour?');
    const forOther = await decide(issue.key, 'size', { question: otherQ });
    expect(
      (await answer(tok.agent, q, { text: 'large', source: { decision: forOther } })).body.code,
    ).toBe('QUESTION_SOURCE_NOT_ABOUT');
    expect((await stored(q)).status).toBe('open');
    const unknownQ = await api(
      tok.owner,
      'POST',
      `/api/projects/${projectId}/support/room-decisions`,
      {
        attachTo: issue.key,
        key: 'x',
        value: 'y',
        by: 'tungdd',
        question: randomUUID(),
      },
    );
    expect(JSON.stringify(unknownQ.body)).toContain('SUPPORT_DECISION_QUESTION_UNKNOWN');
  });

  it('settles a question standing on a requirement with the decision recorded on REQ-n, refused without it', async () => {
    const req = await createTestRequirement(projectId, ++seq, 'Default flag');
    const q = randomUUID();
    await askQuestion({
      id: q,
      projectId,
      askedBy: ownerId,
      prompt: 'Is the default required?',
      blockerKind: 'human',
      serious: true,
      answer: { shape: 'free_text', needed: 'yes or no', recommended: 'no' },
      about: { requirement: req.key },
    });
    const bare = await answer(tok.agent, q, { text: 'no', note: 'tungdd said so' });
    expect(bare.body.code).toBe('QUESTION_OWED_BY_PERSON');
    const other = await issueNew();
    const elsewhere = await decide(other.key, 'default-required', { question: q });
    expect(
      (await answer(tok.agent, q, { text: 'no', source: { decision: elsewhere } })).body.code,
    ).toBe('QUESTION_SOURCE_ELSEWHERE');
    const decision = await decide(req.key, 'default-required', { question: q });
    const listed = await api(
      tok.owner,
      'GET',
      `/api/projects/${projectId}/support/room-decisions?attachTo=${req.key}`,
    );
    expect(JSON.stringify(listed.body)).toContain(decision);
    const res = await answer(tok.agent, q, { text: 'no', source: { decision } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await stored(q)).status).toBe('answered');
  });

  it('settles a question standing on no item (a rule\u2019s) with the decision recorded for its id alone (FB-1224)', async () => {
    const q = randomUUID();
    await askQuestion({
      id: q,
      projectId,
      askedBy: ownerId,
      prompt: 'Which site first?',
      blockerKind: 'human',
      serious: true,
      answer: { shape: 'free_text', needed: 'a site', recommended: 'a' },
    });
    const bare = await answer(tok.agent, q, { text: 'a', note: 'tungdd said so' });
    expect(bare.body.code).toBe('QUESTION_OWED_BY_PERSON');
    expect(JSON.stringify(bare.body)).toContain('no `attachTo`');
    // recorded for the question alone: no item to attach to
    const rec = await api(tok.owner, 'POST', `/api/projects/${projectId}/support/room-decisions`, {
      key: 'which-site',
      value: 'a',
      by: 'tungdd',
      question: q,
    });
    expect(rec.status, JSON.stringify(rec.body)).toBe(201);
    const decision = (rec.body as { decision: { id: string } }).decision.id;
    // no question and no item is refused by name
    const none = await api(tok.owner, 'POST', `/api/projects/${projectId}/support/room-decisions`, {
      key: 'k',
      value: 'v',
      by: 'tungdd',
    });
    expect(none.status).toBe(400);
    // a question that stands on an item is not recorded without it
    const issue = await issueNew();
    const onIssue = await personsQuestion(issue.id);
    const bad = await api(tok.owner, 'POST', `/api/projects/${projectId}/support/room-decisions`, {
      key: 'k2',
      value: 'v',
      by: 'tungdd',
      question: onIssue,
    });
    expect(JSON.stringify(bad.body)).toContain('SUPPORT_DECISION_QUESTION_HAS_ITEM');
    // another itemless question does not take it: it is recorded for a different question
    const q2 = randomUUID();
    await askQuestion({
      id: q2,
      projectId,
      askedBy: ownerId,
      prompt: 'Which page?',
      blockerKind: 'human',
      serious: true,
      answer: { shape: 'free_text', needed: 'a page', recommended: 'x' },
    });
    expect((await answer(tok.agent, q2, { text: 'a', source: { decision } })).body.code).toBe(
      'QUESTION_SOURCE_NOT_ABOUT',
    );
    const res = await answer(tok.agent, q, { text: 'a', source: { decision } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await stored(q)).status).toBe('answered');
  });

  it('takes no source from a person, who answers in their own words, by name', async () => {
    const issue = await issueNew();
    const q = await personsQuestion(issue.id);
    const decision = await decide(issue.key);
    const res = await answer(tok.owner, q, { text: 'no', source: { decision } });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('QUESTION_SOURCE_NOT_TAKEN');
    expect((await answer(tok.owner, q, { text: 'no' })).status).toBe(200);
  });
});

describe('a member’s decision (ISS-2020 c1)', () => {
  it('settles with a plain member’s decision recorded by id', async () => {
    const memberId = (await createTestUser({ verified: true })).id;
    await addProjectMember(projectId, memberId, 'member');
    await rows(sql`UPDATE users SET display_name = NULL WHERE id = ${memberId}`);
    const issue = await issueNew();
    const q = await personsQuestion(issue.id);
    const d = await decide(issue.key, 'size', { by: memberId, question: q });
    const res = await answer(tok.agent, q, { text: 'large', source: { decision: d } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });
});

describe('the room-decisions list (ISS-2020 c3)', () => {
  it('shows a decision recorded only against a question, and refuses a list that names nothing', async () => {
    const q = randomUUID();
    await askQuestion({
      id: q,
      projectId,
      askedBy: ownerId,
      prompt: 'Which site first?',
      blockerKind: 'human',
      serious: true,
      answer: { shape: 'free_text', needed: 'a site', recommended: 'a' },
    });
    const rec = await api(tok.owner, 'POST', `/api/projects/${projectId}/support/room-decisions`, {
      key: 'which-site',
      value: 'a',
      by: 'tungdd',
      question: q,
    });
    const decision = (rec.body as { decision: { id: string } }).decision.id;
    const listed = await api(
      tok.owner,
      'GET',
      `/api/projects/${projectId}/support/room-decisions?question=${q}`,
    );
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(JSON.stringify(listed.body)).toContain(decision);
    const neither = await api(
      tok.owner,
      'GET',
      `/api/projects/${projectId}/support/room-decisions`,
    );
    expect(neither.status).toBe(400);
  });
});

describe('a question that stands on no item (ISS-1985 c5)', () => {
  it('is told what to record, never "another item", where it cites a decision recorded on an item', async () => {
    const q2 = randomUUID();
    await askQuestion({
      id: q2,
      projectId,
      askedBy: ownerId,
      prompt: 'Which page?',
      blockerKind: 'human',
      serious: true,
      answer: { shape: 'free_text', needed: 'a page', recommended: 'x' },
    });
    const issue = await issueNew();
    const onItem = await decide(issue.key, 'item-key');
    const cited = await answer(tok.agent, q2, { text: 'a', source: { decision: onItem } });
    expect(cited.body.code).toBe('QUESTION_SOURCE_NOT_ABOUT');
    expect(JSON.stringify(cited.body)).not.toContain('another item');
    expect(JSON.stringify(cited.body)).toContain(`question: ${q2}`);
    expect((await stored(q2)).status).not.toBe('answered');
  });
});
