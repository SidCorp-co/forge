import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-post-answer.ts
// @direct-test-of packages/core/src/support/sent-posts.ts
// @direct-test-of packages/core/src/support/thread.ts
// @direct-test-of packages/core/src/integrations/rocketchat/rest-client.ts
// ISS-2313: a master's post the chat server refuses (a revoked bot token, 401) is refused by name with nothing
// posted, and a step failing after the chat took the post answers it as posted, never a bare 500.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

const post = (body: unknown) =>
  api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, body);
const linesIn = (thread: string) => chat.linesIn(chat.rid).filter((l) => l.tmid === thread);
const messageRow = async (externalId: string) => {
  await expect
    .poll(
      async () =>
        (
          await rows(
            sql`SELECT 1 FROM support_actions WHERE external_id = ${externalId} AND kind = 'message_in'`,
          )
        ).length,
      { timeout: 15_000 },
    )
    .toBe(1);
  const [row] = await rows<{ id: string }>(
    sql`SELECT id FROM support_actions WHERE external_id = ${externalId} AND kind = 'message_in'`,
  );
  return String(row?.id);
};
const masterPosts = (thread: string) =>
  rows(
    sql`SELECT 1 FROM support_actions WHERE thread = ${thread} AND tool = 'master_post' AND kind = 'routed'`,
  );

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({ rids: [chat.rid], masterVoice: { projects: [slug], readers: 'users' } });
}, 120_000);

afterEach(async () => {
  chat.postRefusedWith = null;
  await db.execute(sql`DROP TRIGGER IF EXISTS iss2313_after_send ON support_actions`);
  await db.execute(sql`DROP FUNCTION IF EXISTS iss2313_after_send()`);
});

afterAll(() => w.stop());

describe('a master post the chat server does not take', () => {
  it('is refused by name when the chat refuses the bot credential, with nothing posted or recorded', async () => {
    const thread = await chat.say(chat.bob, 'Mình chọn 2: chưa deploy bản này tối nay.');
    const answered = await messageRow(thread);
    chat.postRefusedWith = 401;
    const out = await post({ rid: chat.rid, thread, answers: [answered], text: 'Dạ, em giữ lại.' });
    expect(out.status, JSON.stringify(out.body)).toBe(503);
    expect(refusalCodes(out.body as Record<string, unknown>)).toEqual(['SUPPORT_CHAT_REFUSED_POST']);
    expect(JSON.stringify(out.body)).toMatch(/deactivated or its token revoked.*restore the bot.*Nothing was posted/);
    expect(linesIn(thread)).toEqual([]);
    expect(await masterPosts(thread)).toEqual([]);
    chat.postRefusedWith = null;
    const again = await post({ rid: chat.rid, thread, answers: [answered], text: 'Dạ, em giữ lại.' });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect(linesIn(thread)).toHaveLength(1);
  });

  it('answers a post the chat took as posted when a step after the send fails, so nobody posts it twice', async () => {
    const thread = await chat.say(chat.bob, 'Bản 0.5.0 chấm xong chưa em?');
    const answered = await messageRow(thread);
    await db.execute(sql`CREATE FUNCTION iss2313_after_send() RETURNS trigger AS $$
      BEGIN
        IF NEW.tool = 'master_post' THEN RAISE EXCEPTION 'planted failure after the chat send'; END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await db.execute(
      sql`CREATE TRIGGER iss2313_after_send BEFORE INSERT ON support_actions FOR EACH ROW EXECUTE FUNCTION iss2313_after_send()`,
    );
    const out = await post({ rid: chat.rid, thread, answers: [answered], text: 'Dạ chưa, em báo ngay khi xong.' });
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    const body = out.body as { messageId: string; thread: string; note: string };
    const [line] = linesIn(thread);
    expect(linesIn(thread)).toHaveLength(1);
    expect(body.messageId).toBe(line?.id);
    expect(body.thread).toBe(thread);
    expect(body.note).toMatch(/The text was posted .* do not post it again/);
  });
});
