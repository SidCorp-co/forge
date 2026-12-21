import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { roomAsksLine } from '../../src/masters/owed-room-asks.js';
import { ASKED_REMIND_AFTER_MS } from '../../src/support/master-voice-asked.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-asked.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/masters/owed-room-asks.ts
//
// ISS-1985 criterion 4: a master asks the person in a thread other than the waiting message's own (a room's
// top level takes no post), so nothing answered that message's thread and every pass listed it overdue and
// asked again. A post naming the owed item in `asks` records it as asked and waiting.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const post = (body: unknown) =>
  api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, body);
const recorded = (ext: string) =>
  rows<{ id: string }>(
    sql`SELECT id FROM support_actions WHERE external_id = ${ext} AND kind = 'message_in'`,
  );
const owed = async () => roomMessagesOwed(w.projectId);
/** The waiting message, written 3 hours ago, so it is past the overdue mark the old line reads. */
async function waiting(text: string): Promise<{ thread: string; id: string }> {
  const thread = await chat.say(chat.bob, text);
  await expect.poll(async () => (await recorded(thread)).length, { timeout: 15_000 }).toBe(1);
  const id = String((await recorded(thread))[0]?.id);
  await db.execute(
    sql`UPDATE support_actions SET created_at = ${sqlTimestamp(new Date(Date.now() - 3 * 3_600_000))} WHERE id = ${id}::uuid`,
  );
  return { thread, id };
}

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({ rids: [chat.rid], masterVoice: { projects: [slug], readers: 'users' } });
}, 120_000);

afterAll(() => w.stop());

describe('an ask the master posted outside the waiting message thread', () => {
  it('planted: a top-level ask alone leaves the message listed and overdue, every pass', async () => {
    const m = await waiting('Mình cần chốt size áo nào, M hay L?');
    const opened = await post({ rid: chat.rid, text: 'Anh chị chốt giúp size áo M hay L nhé?' });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    for (let pass = 0; pass < 2; pass++) {
      const item = (await owed()).find((o) => o.id === m.id);
      expect(item, 'still owed').toBeDefined();
      expect(item?.asked).toBeUndefined();
    }
  });

  it('green: naming it in asks records it as asked and waiting, not overdue, on every later pass', async () => {
    const m = await waiting('Còn kịp đổi màu không ạ?');
    const asked = await post({
      rid: chat.rid,
      text: 'Anh chị muốn đổi sang màu nào ạ?',
      asks: m.id,
    });
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const messageId = (asked.body as { messageId: string }).messageId;
    for (let pass = 0; pass < 2; pass++) {
      const item = (await owed()).find((o) => o.id === m.id);
      expect(item?.asked?.messageId).toBe(messageId);
      const line = roomAsksLine([
        {
          id: m.id,
          rid: chat.rid,
          thread: m.thread,
          question: 'x',
          sinceMs: item?.sinceMs ?? 0,
          heard: {
            author: 'Bob',
            messageId: m.thread,
            edit: false,
            ...(item?.asked ? { asked: item.asked } : {}),
            // what the owed port gives it: neither flag where asked
          },
        },
      ]);
      expect(line).toContain('ALREADY ASKED');
      expect(line).toContain(messageId);
      expect(line).not.toContain('OVERDUE');
      expect(line).not.toContain('NO STATUS LINE YET');
      expect(line).toContain('post nothing about it again');
    }
  });

  it('the person writing in the thread ends the wait: it is listed as any waiting message', async () => {
    const m = await waiting('Em cần hỏi về phí ship, bao nhiêu vậy?');
    await post({ rid: chat.rid, text: 'Anh chị ở tỉnh nào ạ?', asks: m.id });
    expect((await owed()).find((o) => o.id === m.id)?.asked).toBeDefined();
    await chat.say(chat.bob, 'Ở Đà Nẵng nhé.', m.thread);
    await expect
      .poll(async () => (await owed()).find((o) => o.id === m.id)?.asked, { timeout: 15_000 })
      .toBeUndefined();
  });

  it('the reminder time passing lists it owed again', async () => {
    const m = await waiting('Bao giờ có hàng, cho mình biết với?');
    await post({ rid: chat.rid, text: 'Anh chị cần hàng ngày nào ạ?', asks: m.id });
    await db.execute(
      sql`UPDATE support_actions SET created_at = ${sqlTimestamp(new Date(Date.now() - ASKED_REMIND_AFTER_MS - 60_000))}
           WHERE tool = 'asked_waiting' AND input->>'of' = ${m.id}`,
    );
    expect((await owed()).find((o) => o.id === m.id)?.asked).toBeUndefined();
  });

  it('an asks naming no waiting message is refused by name and posts nothing', async () => {
    const before = chat.linesIn(chat.rid).length;
    const bad = await post({
      rid: chat.rid,
      text: 'Anh chị chốt giúp nhé?',
      asks: '00000000-0000-4000-8000-000000000000',
    });
    expect(refusalCodes(bad.body)).toContain('SUPPORT_ASKS_UNKNOWN');
    expect(chat.linesIn(chat.rid).length).toBe(before);
  });
});
