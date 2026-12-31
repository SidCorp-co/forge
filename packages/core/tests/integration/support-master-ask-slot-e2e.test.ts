import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-post.ts
// @direct-test-of packages/core/src/support/master-post.ts

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

const post = (body: unknown) =>
  api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, body);
const asks = () =>
  rows<{ state: string; subject: string }>(
    sql`SELECT state, subject FROM conversation_asks ORDER BY reserved_at`,
  );

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({
    rids: [chat.rid],
    support: { readers: 'users' },
    masterVoice: { projects: [slug] },
  });
}, 120_000);

afterAll(() => w.stop());

const question = (statement: string, subject = 'which mockup column order') => ({
  person: chat.bob.userId,
  subject,
  statement,
});

describe('a question a master posts names its slot', () => {
  it('reserves the slot before the words go out, marks it sent, and refuses a repeat by name with nothing posted', async () => {
    const thread = await chat.say(chat.bob, 'Mockup 37 còn lệch quy tắc cũ.');
    await expect
      .poll(
        async () =>
          (await rows(sql`SELECT 1 FROM support_actions WHERE external_id = ${thread}`)).length,
      )
      .toBeGreaterThan(0);
    const first = await post({
      thread,
      rid: chat.rid,
      text: 'Anh chọn giúp em: cột 1a hay 1b?',
      ask: question('Which column order does bob want, 1a or 1b?'),
    });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect((first.body as { ask?: string }).ask).toMatch(/^[0-9a-f-]{36}$/);
    expect(await asks()).toEqual([{ state: 'sent', subject: 'which mockup column order' }]);

    const lines = chat.linesIn(chat.rid).length;
    const again = await post({
      thread,
      rid: chat.rid,
      text: 'Anh ơi, cột 1a hay 1b ạ?',
      ask: question('Asking bob again which column order he wants.'),
    });
    expect(again.status, JSON.stringify(again.body)).toBe(422);
    expect(JSON.stringify(again.body)).toContain('TREE_ASK_OUTSTANDING');
    expect(JSON.stringify(again.body)).toContain('Nothing was posted');
    expect(chat.linesIn(chat.rid)).toHaveLength(lines);
    expect(await asks()).toHaveLength(1);
  });

  it('refuses an ask named where no voiced thread holds a slot, by name', async () => {
    const open = await post({
      rid: chat.rid,
      text: 'Anh duyệt giúp em bản này.',
      ask: question('Approve the build?', 'approve the build'),
    });
    expect(open.status).toBe(409);
    expect(refusalCodes(open.body)).toContain('SUPPORT_ASK_NOT_VOICED');
  });
});

describe('a master post putting an open question holds it (ISS-2400 c5)', () => {
  it('binds the ask to the question its `asks` names, and refuses that question to anyone else while it stands', async () => {
    const steps = [
      {
        round: 1,
        prompt: 'Ship the March layout?',
        askedAt: new Date().toISOString(),
        answerShape: 'free_text',
        needed: 'x',
      },
    ];
    const [q] = await rows<{ id: string }>(
      sql`INSERT INTO agent_questions (id, project_id, status, blocker_kind, steps)
          VALUES (gen_random_uuid(), ${w.projectId}::uuid, 'open', 'human', ${JSON.stringify(steps)}::jsonb) RETURNING id`,
    );
    const thread = await chat.say(chat.bob, 'Layout tháng 3 thế nào rồi?');
    await expect
      .poll(
        async () =>
          (await rows(sql`SELECT 1 FROM support_actions WHERE external_id = ${thread}`)).length,
      )
      .toBeGreaterThan(0);
    const first = await post({
      thread,
      rid: chat.rid,
      text: 'Anh duyệt layout tháng 3 chưa ạ?',
      asks: q?.id,
      ask: question('Does bob ship the March layout?', 'march layout to bob'),
    });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const [held] = await rows<{ question_id: string | null }>(
      sql`SELECT question_id FROM conversation_asks WHERE subject = 'march layout to bob'`,
    );
    expect(held?.question_id).toBe(q?.id);
    const elsewhere = await chat.say(chat.alice, 'Em hỏi layout tháng 3.');
    await expect
      .poll(
        async () =>
          (await rows(sql`SELECT 1 FROM support_actions WHERE external_id = ${elsewhere}`)).length,
      )
      .toBeGreaterThan(0);
    const other = await post({
      thread: elsewhere,
      rid: chat.rid,
      text: 'Chị duyệt layout tháng 3 giúp em nhé?',
      ask: {
        ...question('Does the owner ship the March layout?', 'march layout to owner'),
        person: chat.alice.userId,
        question: q?.id,
        opensPoint: true,
      },
    });
    expect(other.status, JSON.stringify(other.body)).toBe(422);
    expect(JSON.stringify(other.body)).toContain('TREE_ASK_OUTSTANDING');
    expect(JSON.stringify(other.body)).toContain((first.body as { ask: string }).ask);
  });
});
