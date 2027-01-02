/**
 * ISS-2282 c51, c52: an ask outside the bound room reads as asked once the decision cites its case message or names who asked, where and when.
 * @direct-test-of packages/core/src/issues/unasked-person-wait.ts
 * @direct-test-of packages/core/src/issues/case-ask-cited.ts
 * @direct-test-of packages/core/src/issues/record-events/write.ts
 * @direct-test-of packages/core/src/issues/record-events/decision-read.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { unaskedPersonWaitsOf } from '../../src/issues/unasked-person-wait.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';

let home = '';
let seated = '';
let bystander = '';
let caseId = '';
const token = {} as Record<'home' | 'seated' | 'bystander', string>;
const owners = {} as Record<'seated' | 'bystander', string>;
let seq = 400;

const later = () => new Date(Date.now() + 13 * 3_600_000);
const listed = async (projectId: string, issueId: string) =>
  (await unaskedPersonWaitsOf(projectId, later())).filter((u) => u.issueId === issueId);
const decide = async (who: 'seated' | 'bystander', issueId: string, why: string) => {
  const r = await api(token[who], 'POST', `/api/issues/${issueId}/events`, {
    kind: 'decision',
    contract: 1,
    fields: [
      { key: 'decision', value: 'hold until the owner answers' },
      { key: 'why', value: why },
    ],
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
};
const issueOf = async (who: 'seated' | 'bystander') =>
  (
    await createTestIssue(who === 'seated' ? seated : bystander, owners[who], seq++, {
      status: 'in_progress',
      createdAt: new Date(),
    })
  ).id;

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const homeOwner = await createTestUser({ verified: true });
  const seatedOwner = await createTestUser({ verified: true });
  const otherOwner = await createTestUser({ verified: true });
  home = (await createTestProject(homeOwner.id)).id;
  seated = (await createTestProject(seatedOwner.id)).id;
  bystander = (await createTestProject(otherOwner.id)).id;
  owners.seated = seatedOwner.id;
  owners.bystander = otherOwner.id;
  token.home = await userToken(homeOwner.id);
  token.seated = await userToken(seatedOwner.id);
  token.bystander = await userToken(otherOwner.id);
  const opened = await api(token.home, 'POST', `/api/projects/${home}/cases`, {
    title: 'the owner’s sign-in for the shared login',
    as: 'master',
    message: 'Can your owner confirm the sign-in works on his account?',
    seats: [{ role: 'peer_master', projectId: seated }],
  });
  expect(opened.status, JSON.stringify(opened.body)).toBe(201);
  caseId = (opened.body as Doc).id as string;
  for (const body of [
    'I will ask him.',
    'Asked the owner by direct message on 2026-12-28; waiting on his reply.',
  ]) {
    const said = await api(token.home, 'POST', `/api/cases/${caseId}/messages`, {
      as: 'master',
      body,
    });
    expect(said.status, JSON.stringify(said.body)).toBe(200);
  }
}, 120_000);

afterAll(closeWorld);

describe('c51: a decision citing the case message that records the ask', () => {
  it('reads as asked by the case’s short id and message number, and by its full id', async () => {
    const short = await issueOf('seated');
    await decide(
      'seated',
      short,
      `the owner was asked by direct message, case ${caseId.slice(0, 8)} message 3`,
    );
    expect(await listed(seated, short)).toEqual([]);
    const full = await issueOf('seated');
    await decide(
      'seated',
      full,
      `asked by roto, recorded in case ${caseId}, message #3; no answer yet`,
    );
    expect(await listed(seated, full)).toEqual([]);
  });

  it('still alarms on a message the case does not hold, an unknown case, or words alone', async () => {
    for (const why of [
      `the owner was asked, case ${caseId.slice(0, 8)} message 9`,
      'the owner was asked, case 0badc0de message 3',
      'the owner was already asked by direct message by roto; waiting on him',
    ]) {
      const id = await issueOf('seated');
      await decide('seated', id, why);
      expect(await listed(seated, id), why).toMatchObject([{ stage: 'owner', who: 'the owner' }]);
    }
  });

  it('still alarms where the issue’s project has no seat in the cited case', async () => {
    const id = await issueOf('bystander');
    await decide('bystander', id, `the owner was asked, case ${caseId.slice(0, 8)} message 3`);
    expect(await listed(bystander, id)).toMatchObject([{ stage: 'owner' }]);
  });

  it('a later decision that no longer cites the ask is read on its own words', async () => {
    const id = await issueOf('seated');
    await decide('seated', id, `the owner was asked, case ${caseId.slice(0, 8)} message 3`);
    expect(await listed(seated, id)).toEqual([]);
    await decide('seated', id, 'still held for the owner to approve the sign-in');
    expect(await listed(seated, id)).toMatchObject([{ stage: 'owner' }]);
  });
});

describe('c52: an ask outside the bound room recorded with who, where and when', () => {
  const PARTS = [
    { key: 'asked-by', value: 'roto' },
    { key: 'asked-where', value: 'a direct message to the owner' },
    { key: 'asked-at', value: '2026-12-28 about 03:15Z' },
  ];
  const record = (issueId: string, parts: { key: string; value: string }[]) =>
    api(token.seated, 'POST', `/api/issues/${issueId}/events`, {
      kind: 'decision',
      contract: 1,
      fields: [
        { key: 'decision', value: 'hold until the owner answers' },
        { key: 'why', value: 'roto asked the owner by direct message; no chat id is on record' },
        ...parts,
      ],
    });

  it('sid-sso ISS-41 2026-12-29: the three parts recorded, it is not listed; the same in words alone still is', async () => {
    const parted = await issueOf('seated');
    const r = await record(parted, PARTS);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await listed(seated, parted)).toEqual([]);
    const words = await issueOf('seated');
    expect((await record(words, [])).status).toBe(201);
    expect(await listed(seated, words)).toMatchObject([{ stage: 'owner', who: 'the owner' }]);
  });

  it('a record missing a part, or with one blank, is refused naming it, and nothing is written', async () => {
    const id = await issueOf('seated');
    const missing = await record(id, PARTS.slice(0, 2));
    expect(missing.status, JSON.stringify(missing.body)).toBe(422);
    expect(JSON.stringify(missing.body)).toContain('EVENT_ASK_INCOMPLETE');
    expect(JSON.stringify(missing.body)).toContain('`asked-at`');
    const blank = await record(id, [PARTS[0], { key: 'asked-where', value: '  ' }, PARTS[2]] as {
      key: string;
      value: string;
    }[]);
    expect(JSON.stringify(blank.body)).toContain('`asked-where`');
    expect(await listed(seated, id)).toEqual([]);
  });

  it('`answers` naming no open question of the issue is refused by name; one naming its open question is taken (ISS-2283 c140)', async () => {
    const id = await issueOf('seated');
    const [q] = await db.execute<{ id: string }>(sql`
      INSERT INTO agent_questions (id, project_id, issue_id, status, blocker_kind, steps)
      VALUES (${randomUUID()}::uuid, ${seated}::uuid, ${id}::uuid, 'open', 'human',
              ${JSON.stringify([{ round: 1, prompt: 'Which mail host?', askedAt: new Date().toISOString(), answerShape: 'free_text', needed: 'a decision' }])}::jsonb)
      RETURNING id`);
    const unknown = await record(id, [{ key: 'answers', value: 'deadbeef' }]);
    expect(unknown.status, JSON.stringify(unknown.body)).toBe(422);
    expect(JSON.stringify(unknown.body)).toContain('EVENT_ANSWERS_UNKNOWN');
    expect(JSON.stringify(unknown.body)).toContain(String(q?.id).slice(0, 8));
    const taken = await record(id, [{ key: 'answers', value: String(q?.id).slice(0, 8) }]);
    expect(taken.status, JSON.stringify(taken.body)).toBe(201);
  });
});
