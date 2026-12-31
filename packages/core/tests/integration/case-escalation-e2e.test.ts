import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestUser } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/development/needs-you-cases.ts
// @direct-test-of packages/core/src/development/needs-you-fold.ts
// @direct-test-of packages/core/src/cases/owner-wait.ts
// @direct-test-of packages/core/src/cases/service.ts
// @direct-test-of packages/core/src/support/owner-ask-case.ts
// @direct-test-of packages/core/src/support/owner-ask.ts
// @direct-test-of packages/core/src/support/owner-answer.ts
//
// ISS-1536 phase 4 (REQ-110): clarify, escalate and follow up are states of the case. A clarify round
// between the room agent and the master reaches neither the owner's list nor any chat; an escalation
// puts the case in the owner's Waiting-on-you list (the one Needs you read) with its options and its
// recommendation, and his answer there lands in the case; Babo may ask him once for that wait in the
// technical channel, and his reply there lands in the case too, the case itself never copied.

const w = new AgentWorld();
let chat: StandInRocketChat;
/** The shared operations room: the project's technical channel is its thread there (ISS-1623). */
let DM = '';
let owner = '';
type Json = Record<string, unknown>;
type Decision = {
  id: string;
  key: string;
  question: string;
  recommended: { answerId: string } | null;
  answers: {
    id: string;
    label: string;
    act: string;
    path: string;
    body: Json;
    recommended: boolean;
  }[];
};

const decisions = async (token: string) => {
  const read = await api(token, 'GET', `/api/projects/${w.projectId}/needs-you/decisions`);
  expect(read.status, JSON.stringify(read.body)).toBe(200);
  return read.body as unknown as { total: number; decisions: Decision[] };
};
const caseDecision = async (token: string, caseId: string) =>
  (await decisions(token)).decisions.find((d) => d.id === `case:${caseId}`);

const openCase = async (title: string, wait?: 'master') => {
  const res = await api(owner, 'POST', `/api/projects/${w.projectId}/cases`, {
    title,
    as: 'room_agent',
    message: 'A user’s export lacks a column. Is it the join?',
    seats: [{ role: 'master' }, { role: 'owner' }, { role: 'asker' }],
    ...(wait ? { waitOn: { role: wait } } : {}),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return String(res.body.id);
};
const say = (caseId: string, body: Json) =>
  api(owner, 'POST', `/api/cases/${caseId}/messages`, body);
const escalate = async (caseId: string) => {
  const res = await say(caseId, {
    as: 'master',
    body: 'Re-export every old file, or only the new ones?',
    waitOn: { role: 'owner' },
    options: [
      { label: 'Only the new ones', detail: 'Old files stay as they are.' },
      { label: 'Re-export all' },
    ],
    recommendation: 'Only the new ones',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
};
const view = async (caseId: string) =>
  (await api(owner, 'GET', `/api/cases/${caseId}`)).body as unknown as {
    state: string;
    waitingOn: { role: string } | null;
    log: { by: { role: string }; move: string; body: string }[];
  };
const chatLines = () => chat.linesIn(DM).length + chat.linesIn(chat.rid).length;

beforeAll(async () => {
  await w.openAgent({ sharedRoom: true });
  DM = w.stand.rid3;
  chat = w.stand;
  owner = await userToken(w.ownerId);
}, 120_000);

afterAll(() => w.stop());

describe('a clarify round is internal; an escalation is the owner’s decision in his one list', () => {
  it('a clarify round between the room agent and the master reaches neither his list nor any chat', async () => {
    const lines = chatLines();
    const id = await openCase('Export drops a column', 'master');
    expect(
      (await say(id, { as: 'master', body: 'Which products?', waitOn: { role: 'room_agent' } }))
        .status,
    ).toBe(200);
    expect((await say(id, { as: 'room_agent', body: 'Those with no variants.' })).status).toBe(200);
    expect(await caseDecision(owner, id)).toBeUndefined();
    expect(chatLines()).toBe(lines);
    expect((await view(id)).waitingOn).toBeNull();
  });

  it('an escalated case is a decision of the owner with its options and recommendation, answered from the list into the case', async () => {
    const id = await openCase('Old files after the fix', 'master');
    await escalate(id);
    const d = await caseDecision(owner, id);
    expect(d, 'the escalated case is in his Needs you read').toBeDefined();
    expect(d?.answers.map((a) => a.label)).toEqual([
      'Only the new ones',
      'Re-export all',
      'Decline',
    ]);
    expect(d?.answers.map((a) => a.recommended)).toEqual([true, false, false]);
    expect(d?.recommended?.answerId).toBe(d?.answers[0]?.id);
    // the nav's count and the area row are the same read
    const list = await api(owner, 'GET', `/api/projects/${w.projectId}/needs-you`);
    expect((list.body.items as { key: string }[]).map((i) => i.key)).toContain(id);
    expect(list.body.decisions).toBe((await decisions(owner)).total);
    // somebody who may not decide it is not told it waits on them
    const member = await createTestUser({ verified: true });
    await addProjectMember(w.projectId, member.id, 'member');
    expect(await caseDecision(await userToken(member.id), id)).toBeUndefined();
    // pressing the offered answer is his say in the case
    const press = d?.answers[0];
    expect(press?.act).toBe('case.answer');
    const sent = await api(owner, 'POST', press?.path ?? '', press?.body);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const after = await view(id);
    expect(after).toMatchObject({ state: 'open', waitingOn: null });
    expect(after.log.at(-1)).toMatchObject({ by: { role: 'owner' }, body: 'Only the new ones' });
    expect(await caseDecision(owner, id)).toBeUndefined();
  });

  // ISS-2174 (ISS-2395 c1): his Decline asks why, and his why is his say in the case
  it('a Decline takes none of the options, its reason his say, and is refused by name without one', async () => {
    const id = await openCase('Columns on old exports', 'master');
    await escalate(id);
    const decline = (await caseDecision(owner, id))?.answers.find((a) => a.id === 'decline');
    expect(decline).toMatchObject({
      act: 'case.answer',
      body: { as: 'owner' },
      declines: true,
      needsReason: true,
    });
    const bare = await api(owner, 'POST', decline?.path ?? '', decline?.body);
    expect(bare.status).toBe(400);
    expect(JSON.stringify(bare.body)).toContain('/body');
    expect((await view(id)).waitingOn).toMatchObject({ role: 'owner' });
    const why = 'Neither: the old files were never sent to anyone.';
    const sent = await api(owner, 'POST', decline?.path ?? '', { ...decline?.body, body: why });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const after = await view(id);
    expect(after).toMatchObject({ state: 'open', waitingOn: null });
    expect(after.log.at(-1)).toMatchObject({ by: { role: 'owner' }, body: why });
    expect(await caseDecision(owner, id)).toBeUndefined();
  });
});
