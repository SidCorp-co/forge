import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { personQuestionsLine } from '../../src/masters/owed-stale.js';
import { questionsOwedToPerson } from '../../src/questions/owed-to-person.js';
import { insertAction } from '../../src/support/store.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/questions/open-facts.ts

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let room = '';
let seq = 0;
const ago = (ms: number) => sqlTimestamp(new Date(Date.now() - ms));
const HOUR = 3_600_000;

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({ rids: [chat.rid], masterVoice: { projects: [slug], readers: 'users' } });
  const posted = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, {
    rid: chat.rid,
    text: 'Em mở luồng hỏi anh các việc đang chờ nhé.',
  });
  if (posted.status !== 201) throw new Error(JSON.stringify(posted.body));
  const [r] = await rows<{ id: string }>(sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid}`);
  room = String(r?.id);
}, 120_000);

afterAll(() => w.stop());

const openQuestion = async (prompt: string) => {
  const steps = [
    { round: 1, prompt, askedAt: new Date().toISOString(), answerShape: 'free_text', needed: 'x' },
  ];
  const [q] = await rows<{ id: string }>(
    sql`INSERT INTO agent_questions (id, project_id, status, blocker_kind, steps, about)
        VALUES (gen_random_uuid(), ${w.projectId}::uuid, 'open', 'human', ${JSON.stringify(steps)}::jsonb, '{}'::jsonb)
        RETURNING id`,
  );
  return String(q?.id);
};

const at = async (id: string, msAgo: number) => {
  await rows(sql`UPDATE support_actions SET created_at = ${ago(msAgo)} WHERE id = ${id}::uuid`);
  const [r] = await rows<{ at: Date }>(
    sql`SELECT created_at AS at FROM support_actions WHERE id = ${id}::uuid`,
  );
  return new Date(r?.at ?? 0).toISOString();
};

/** The facts the technical thread was handed for a wait, as `owner-wait-surface.ts` records them. */
const surfaced = async (wait: string, thread: string) => {
  const row = await insertAction({
    roomId: room,
    projectId: w.projectId,
    conversationId: null,
    thread,
    kind: 'message_in',
    actorKind: 'core',
    tool: 'owner_wait_surface',
    input: { note: 'a wait on the owner', wait, round: '1' },
    externalId: `owner-wait:${wait}:${seq++}`,
  });
  await at(String(row?.id), 30 * HOUR);
  return String(row?.id);
};

const masterPost = async (thread: string, input: Record<string, unknown>, msAgo: number) => {
  const messageId = `wait-asked-${seq++}`;
  const row = await insertAction({
    roomId: room,
    projectId: w.projectId,
    conversationId: null,
    thread,
    kind: 'routed',
    actorKind: 'session',
    tool: 'master_post',
    input: { text: 'Anh ơi, việc này chờ anh quyết ạ?', ...input },
    externalId: messageId,
  });
  return { messageId, at: await at(String(row?.id), msAgo) };
};

const settle = async (thread: string, input: Record<string, unknown>) => {
  const row = await insertAction({
    roomId: room,
    projectId: w.projectId,
    conversationId: null,
    thread,
    kind: 'routed',
    actorKind: 'session',
    tool: 'master_settle',
    input: { reason: 'asked already', voice: 'master', for: w.projectId, ...input },
  });
  await at(String(row?.id), 2 * HOUR);
};

const line = async () => personQuestionsLine(await questionsOwedToPerson(w.projectId));
const toAskPart = (text: string) => {
  const cut = text.indexOf('already put to');
  return cut < 0 ? text : text.slice(0, cut);
};
const askedPart = (text: string) => {
  const cut = text.indexOf('already put to');
  return cut < 0 ? '' : text.slice(cut);
};

describe('ISS-2282 c50: a question put to its person through the wait Forge told them about reads as asked', () => {
  // epod: question 30bd12ad, its wait raised 2026-12-26 by post pFdmY7GyYSX2kwANx naming the wait in `answers`
  // and nothing in `asks`; the brief said both "already asked" and "no post has put it"
  it('a master post naming the wait in `answers` puts the question, at that post’s time, thread and message', async () => {
    const q = await openQuestion('Which EPOD warehouse goes first?');
    const thread = `t-${seq++}`;
    const row = await surfaced(`question:${q}`, thread);
    const raised = await masterPost(thread, { answers: [row] }, 26 * HOUR);
    const text = await line();
    expect(toAskPart(text), 'red: listed as one no post has put').not.toContain(q);
    expect(text.split(q).length - 1, 'listed once').toBe(1);
    expect(askedPart(text)).toContain(
      `${q} (0 h open, asked ${raised.at} in thread ${thread} of room ${chat.rid} by message ${raised.messageId}, no answer yet)`,
    );
  });

  it('a settle of the wait naming the earlier post puts it at that post, never at the settle', async () => {
    const q = await openQuestion('Turn the EPOD night shift off?');
    const thread = `t-${seq++}`;
    const row = await surfaced(`question:${q}#2`, thread);
    const earlier = await masterPost(thread, {}, 28 * HOUR);
    await settle(thread, { answers: [row], answer: earlier.messageId });
    const text = await line();
    expect(toAskPart(text)).not.toContain(q);
    expect(askedPart(text)).toContain(
      `asked ${earlier.at} in thread ${thread} of room ${chat.rid} by message ${earlier.messageId}`,
    );
  });

  it('a wait nobody raised, a raise of another wait, and a settle naming no master post leave it once to ask', async () => {
    const q = await openQuestion('Move EPOD invoices to the new template?');
    const thread = `t-${seq++}`;
    const row = await surfaced(`question:${q}`, thread);
    const other = await surfaced('case:00000000-0000-4000-8000-000000000000', thread);
    await masterPost(thread, { answers: [other] }, 26 * HOUR);
    await settle(thread, { answers: [row], answer: 'no-such-post' });
    const reopened = await openQuestion('Close the EPOD pilot?');
    const reopenedRow = await surfaced(`question:${reopened}`, thread);
    const asked = await masterPost(thread, {}, 28 * HOUR);
    await settle(thread, {
      answers: [reopenedRow],
      answer: asked.messageId,
    });
    await rows(
      sql`UPDATE support_actions SET output = '{"reopened":{"by":"x","at":"2026-12-30T00:00:00Z","reason":"not asked"}}'::jsonb
           WHERE tool = 'master_settle' AND input->'answers' ? ${reopenedRow}`,
    );
    const text = await line();
    expect(toAskPart(text).split(q).length - 1, 'listed once, to ask').toBe(1);
    expect(askedPart(text)).not.toContain(q);
    expect(toAskPart(text), 'a reopened settle is no ask').toContain(reopened);
  });
});
