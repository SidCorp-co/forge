// @direct-test-of packages/core/src/questions/answer-source.ts
// @direct-test-of packages/core/src/support/room-decisions.ts
// @direct-test-of packages/core/src/support/question-task.ts
// @direct-test-of packages/core/src/support/decision-writer.ts
// @direct-test-of packages/core/src/product-door/questions-tool.ts
// ISS-2375 (FB-1794): a cited room decision is read by the writer of its message, and its card's REST example is taken.

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { createConnection } from '../../src/integrations/index.js';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/namespace.js';
import { forgeQuestionsTool } from '../../src/product-door/questions-tool.js';
import { askQuestion } from '../../src/questions/index.js';
import { api } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { declareControls } from '../helpers/project-controls.js';

type Json = Record<string, unknown>;

let projectId = '';
let ownerId = '';
let agentId = '';
let seq = 2375;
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

async function personsQuestion(issueId: string): Promise<string> {
  const id = randomUUID();
  await askQuestion({
    id,
    projectId,
    issueId,
    askedBy: ownerId,
    prompt: 'How large is the tour?',
    blockerKind: 'human',
    serious: true,
    answer: { shape: 'free_text', needed: 'a size', recommended: 'large' },
  });
  return id;
}

const decide = async (attachTo: string, key: string, extra: Json) => {
  const res = await api(tok.owner, 'POST', `/api/projects/${projectId}/support/room-decisions`, {
    attachTo,
    key,
    value: 'yes',
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body as { decision: { id: string } }).decision.id;
};

const answer = (token: string, questionId: string, body: Json) =>
  api(token, 'POST', `/api/questions/${questionId}/answer`, { round: 1, ...body });

async function stored(questionId: string) {
  const [row] = await rows<{ status: string }>(
    sql`SELECT status FROM agent_questions WHERE id = ${questionId}`,
  );
  return { status: row?.status };
}

describe('a decision read by the writer of the room message it names (ISS-2375)', () => {
  const SERVER = 'https://chat.galew.test';

  async function room(): Promise<{ id: string; rid: string }> {
    const connection = await createConnection({
      ownerId,
      provider: 'rocketchat',
      config: { serverUrl: SERVER },
      secrets: { authToken: 'bot-token', userId: 'u-bot' },
    });
    const rid = `GALEW${++seq}`;
    const [binding] = await rows<{ id: string }>(sql`
      INSERT INTO integration_bindings (project_id, connection_id, provider, role, config, label)
      VALUES (${projectId}, ${connection.id}, 'rocketchat', 'service', ${JSON.stringify({ rids: [rid] })}::jsonb, 'support')
      RETURNING id`);
    const principal = (await createTestUser({ verified: true })).id;
    const [held] = await rows<{ id: string }>(sql`
      INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, principal_user_id)
      VALUES (${projectId}, ${String(binding?.id)}, ${connection.id}, ${rid}, ${principal})
      RETURNING id`);
    return { id: String(held?.id), rid };
  }

  async function said(at: { id: string; rid: string }, key: string, label: string) {
    const message = `m${++seq}`;
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, external_id)
      VALUES (${at.id}, ${projectId}, 'main', 'message_in', 'member', ${key}, ${label}, ${JSON.stringify({ text: 'ok, làm đi' })}::jsonb, ${message})`);
    return `${at.rid}/${message}`;
  }

  const linked = (key: string, userId: string) =>
    rows(sql`
      INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
      VALUES ('rocketchat', ${namespaceFromServerUrl(SERVER)}, ${key}, ${userId}, 'channel_email_match')`);

  const declare = (decider: Json) =>
    api(tok.owner, 'PUT', `/api/projects/${projectId}/knowledge/carol-decides`, {
      title: 'Carol decides the tour',
      body: 'Owner ruling: carol decides how the tour reads.',
      kind: 'rule',
      confidence: 'verified',
      source: 'owner ruling, ISS-2375',
      scope: 'the tour',
      recheckWhen: 'the owner names another decider',
      metadata: { deciders: [{ member: 'carol', acts: ['release'], ...decider }] },
    });

  it('c1: settles a question put to an account with the decision its linked chat handle wrote, and refuses a stranger’s naming who may answer and how', async () => {
    const orchestrator = (await createTestUser({ verified: true })).id;
    await addProjectMember(projectId, orchestrator, 'admin');
    await rows(sql`UPDATE users SET display_name = 'orchestrator' WHERE id = ${orchestrator}`);
    const at = await room();
    await linked('u-roto', orchestrator);
    const putToAccount = async () => {
      const issue = await issueNew();
      const q = randomUUID();
      await askQuestion({
        id: q,
        projectId,
        issueId: issue.id,
        askedBy: ownerId,
        askedOfUserId: orchestrator,
        prompt: 'Ship FB-3 as it stands?',
        blockerKind: 'human',
        serious: true,
        answer: { shape: 'free_text', needed: 'yes or no', recommended: 'yes' },
      });
      return { q, issue };
    };
    const asked = await putToAccount();
    const roto = await decide(asked.issue.key, 'ship-fb3', {
      by: 'roto',
      message: await said(at, 'u-roto', 'roto'),
      question: asked.q,
    });
    const res = await answer(tok.agent, asked.q, { text: 'yes', source: { decision: roto } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await stored(asked.q)).status).toBe('answered');

    const other = await putToAccount();
    const stranger = await decide(other.issue.key, 'ship-fb3', {
      by: 'mallory',
      message: await said(at, 'u-mallory', 'mallory'),
      question: other.q,
    });
    const refused = await answer(tok.agent, other.q, {
      text: 'yes',
      source: { decision: stranger },
    });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('QUESTION_SOURCE_NOT_PERSON');
    const why = JSON.stringify(refused.body);
    expect(why).toContain('@mallory');
    expect(why).toContain('orchestrator');
    expect(why).toContain(`/api/projects/${projectId}/speaker-links/named`);
    expect(why).toContain('metadata.deciders[].speaker');
    expect((await stored(other.q)).status).toBe('open');
  });

  it('c3: settles with the decision of one declared a decider by chat identity, read from the message’s writer, as by name only', async () => {
    const at = await room();
    for (const decider of [{ speaker: { source: 'rocketchat', externalId: 'u-carol' } }, {}]) {
      const put = await declare(decider);
      expect(put.status, JSON.stringify(put.body)).toBeLessThan(300);
      const issue = await issueNew();
      const q = await personsQuestion(issue.id);
      const d = await decide(issue.key, 'tour', {
        by: 'carol',
        message: await said(at, 'u-carol', 'carol'),
        question: q,
      });
      const res = await answer(tok.agent, q, { text: 'large', source: { decision: d } });
      expect(res.status, `${JSON.stringify(decider)}: ${JSON.stringify(res.body)}`).toBe(200);
    }
    await declare({ speaker: { source: 'rocketchat', externalId: 'u-carol' } });
    const issue = await issueNew();
    const q = await personsQuestion(issue.id);
    const posing = await decide(issue.key, 'tour', {
      by: 'carol',
      message: await said(at, 'u-eve', 'eve'),
      question: q,
    });
    const refused = await answer(tok.agent, q, { text: 'large', source: { decision: posing } });
    expect(refused.body.code).toBe('QUESTION_SOURCE_NOT_PERSON');
  });
});

describe('the questions.answer card over REST (ISS-2375 c2)', () => {
  it('sends its REST example to POST /api/questions/:id/answer and is taken, with no key refused', async () => {
    const card = forgeQuestionsTool({} as never).cards?.answer;
    const shown = { ...(card?.restExample as Json) };
    expect(shown).not.toHaveProperty('projectId');
    expect(shown).not.toHaveProperty('questionId');
    const issue = await issueNew();
    const q = randomUUID();
    await askQuestion({
      id: q,
      projectId,
      issueId: issue.id,
      askedBy: ownerId,
      prompt: 'Web app first?',
      blockerKind: 'human',
      answer: {
        shape: 'choice',
        recommendedOptionId: 'web',
        options: ['web', 'mobile'].map((id) => ({
          id,
          label: `${id} first`,
          authority: 'writer' as const,
          bindsTo: 'project' as const,
          executedBy: 'agent' as const,
        })),
      },
    });
    const res = await api(tok.agent, 'POST', `/api/questions/${q}/answer`, {
      ...shown,
      optionId: 'web',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await stored(q)).status).toBe('answered');
  });
});
