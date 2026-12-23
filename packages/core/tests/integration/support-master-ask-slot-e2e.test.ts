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
//
// ISS-2039 criterion 4: a question a master puts to a person in a voiced thread reserves its slot before
// the words go out. Live (2026-12-23 16:57Z) the master's question took none, so nothing could refuse a repeat.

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
