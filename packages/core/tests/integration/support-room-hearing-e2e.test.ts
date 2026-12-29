import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { warmColdRooms } from '../../src/support/index.js';
import { resetHearingForTest } from '../../src/support/room-hearing.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { untilReceived } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/room-hearing.ts
// @direct-test-of packages/core/src/support/room-unanswered.ts
// @direct-test-of packages/core/src/support/room-unread.ts
// @direct-test-of packages/core/src/support/room-alarm.ts

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

const recorded = (ext: string) =>
  rows<{ id: string }>(
    sql`SELECT id FROM support_actions WHERE external_id = ${ext} AND kind = 'message_in'`,
  );
const bells = () =>
  rows<{ title: string; body: string | null }>(
    sql`SELECT n.title, n.body FROM notification_deliveries d
          JOIN notification_delivery_members m ON m.delivery_id = d.id
          JOIN notifications n ON n.id = m.notification_id
         WHERE d.user_id = ${w.ownerId}::uuid AND n.type = 'ops_alert'`,
  );
const bellsNaming = async (word: string) =>
  (await bells()).filter((b) => `${b.title}\n${b.body}`.includes(word));
const writtenAgo = (ext: string, ms: number) =>
  db.execute(
    sql`UPDATE support_actions SET created_at = ${sqlTimestamp(new Date(Date.now() - ms))}
         WHERE external_id = ${ext} AND kind = 'message_in'`,
  );

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({ rids: [chat.rid], masterVoice: { projects: [slug], readers: 'users' } });
  await vi.waitFor(() => expect(chat.subscriptions).toBeGreaterThan(0), { timeout: 15_000 });
}, 120_000);

afterAll(() => w.stop());

describe('a bound room the live stream handed nothing of', () => {
  it('planted: a message the stream never carried, in a room nobody had written in, is taken at the next sweep', async () => {
    await warmColdRooms();
    const id = chat.wroteWhileAway(chat.rid, chat.bob, 'Đơn 12 đâu rồi ạ?', new Date());
    await warmColdRooms();
    expect(await recorded(id)).toHaveLength(1);
  });

  it('planted: a room read once, then written in again while the socket missed it, is read again', async () => {
    await warmColdRooms();
    const id = chat.wroteWhileAway(chat.rid, chat.bob, 'Còn đơn 13 nữa ạ', new Date());
    await warmColdRooms();
    expect(await recorded(id)).toHaveLength(1);
  });
});

describe('a bound room that cannot be read', () => {
  it('planted: a room-not-found answer is told naming it, never read as an empty room', async () => {
    chat.historyNotFound = chat.rid;
    chat.wroteWhileAway(chat.rid, chat.bob, 'Có ai đọc được không?', new Date());
    await warmColdRooms();
    await warmColdRooms();
    const told = await bellsNaming('error-room-not-found');
    expect(told).toHaveLength(1);
    expect(told[0]?.body).toContain(chat.rid);
    chat.historyNotFound = null;
  });
});

describe('the socket and the bot come and go', () => {
  it('planted: a message missed while the socket was down is taken at the reconnect, with no sweep', async () => {
    await warmColdRooms();
    const subscribed = chat.subscriptions;
    const id = chat.wroteWhileAway(chat.rid, chat.bob, 'Lúc mất mạng em nhắn ạ', new Date());
    chat.dropSockets();
    await vi.waitFor(() => expect(chat.subscriptions).toBeGreaterThan(subscribed), {
      timeout: 20_000,
    });
    await vi.waitFor(async () => expect(await recorded(id)).toHaveLength(1), { timeout: 20_000 });
  });

  it('planted: a room the bot joins after the socket subscribed is read at the next sweep', async () => {
    chat.botIsMember = false;
    chat.historyNotFound = chat.rid;
    const id = chat.wroteWhileAway(chat.rid, chat.bob, 'Em vừa thêm bot vào nhóm ạ', new Date());
    await warmColdRooms();
    expect(await recorded(id)).toHaveLength(0);
    chat.botIsMember = true;
    chat.historyNotFound = null;
    await warmColdRooms();
    expect(await recorded(id)).toHaveLength(1);
  });
});

describe('a member message nobody answers', () => {
  it('planted: alerts at 5 minutes and not at 4, once, naming the room, the message and the absent master', async () => {
    const id = await chat.say(chat.bob, 'Shop không đăng nhập được');
    await expect.poll(async () => (await recorded(id)).length, { timeout: 15_000 }).toBe(1);
    await untilReceived();
    await writtenAgo(id, 4 * 60_000);
    await warmColdRooms();
    expect(await bellsNaming(id)).toHaveLength(0);
    await writtenAgo(id, 6 * 60_000);
    const lines = chat.lines.length;
    await warmColdRooms();
    await warmColdRooms();
    expect(chat.lines).toHaveLength(lines);
    const told = await bellsNaming(id);
    expect(told).toHaveLength(1);
    expect(told[0]?.body).toContain(chat.rid);
    expect(told[0]?.body).toContain('no master is placed');
    expect(told[0]?.body).toContain('The chat notice was refused: SUPPORT_TECHNICAL_CHANNEL');
    const claimed = await rows(sql`
      SELECT 1 FROM support_actions
       WHERE tool = 'unanswered_alarm' AND external_id = ${(await recorded(id))[0]?.id}`);
    expect(claimed).toHaveLength(1);
  });

  it('planted: a master stood down is named as why', async () => {
    await db.execute(sql`
      INSERT INTO master_stand_downs (project_id, stood_down_by, stood_down_at, why, seen_at)
      VALUES (${w.projectId}::uuid, 'the owner', now(), 'quota', now())`);
    const id = await chat.say(chat.bob, 'Alo có ai không ạ');
    await expect.poll(async () => (await recorded(id)).length, { timeout: 15_000 }).toBe(1);
    await untilReceived();
    await writtenAgo(id, 6 * 60_000);
    await warmColdRooms();
    expect((await bellsNaming(id))[0]?.body).toContain('its master is stood down by the owner');
  });

  it('alerts for one whose receiver failed to start', async () => {
    const id = await chat.say(chat.bob, 'Tin này chưa ai nhận');
    await expect.poll(async () => (await recorded(id)).length, { timeout: 15_000 }).toBe(1);
    await untilReceived();
    await db.execute(sql`
      UPDATE support_actions SET output = jsonb_set(COALESCE(output, '{}'::jsonb), '{receiver}', '{"state":"failed"}')
       WHERE external_id = ${id} AND kind = 'message_in'`);
    await writtenAgo(id, 6 * 60_000);
    await warmColdRooms();
    expect(await bellsNaming(id)).toHaveLength(1);
  });

  it('planted: never alerts for one a master settled or answered by name, nor for a retracted one', async () => {
    const written = async (text: string) => {
      const id = await chat.say(chat.bob, text);
      await expect.poll(async () => (await recorded(id)).length, { timeout: 15_000 }).toBe(1);
      await untilReceived();
      return { id, row: String((await recorded(id))[0]?.id) };
    };
    const master = (door: string, body: unknown) =>
      api(w.owner, 'POST', `/api/projects/${w.projectId}/support/${door}`, body);
    const answered = await written('Đơn 41 xong chưa ạ?');
    const post = await master('master-posts', {
      rid: chat.rid,
      thread: answered.id,
      text: 'Đơn 41 xong rồi ạ.',
      answers: [answered.row],
    });
    expect(post.status, JSON.stringify(post.body)).toBe(201);
    const settled = await written('Đơn 40 xong chưa ạ?');
    // a post naming nothing settles nothing by itself; the settle does
    const told = await master('master-posts', {
      rid: chat.rid,
      thread: settled.id,
      text: 'Đơn 40 đã xong từ sáng ạ.',
    });
    expect(told.status, JSON.stringify(told.body)).toBe(201);
    const settle = await master('master-settles', {
      rid: chat.rid,
      thread: settled.id,
      messages: [settled.row],
      answer: (told.body as { messageId: string }).messageId,
      reason: 'the person was told in another thread',
    });
    expect(settle.status, JSON.stringify(settle.body)).toBeLessThan(300);
    const retracted = await written('Đơn 42 xong chưa ạ?');
    await db.execute(sql`
      UPDATE support_actions SET output = jsonb_set(output, '{voiced,retracted}', '{"at":"2026-12-27T00:00:00Z"}')
       WHERE id = ${retracted.row}::uuid`);
    const lines = chat.lines.length;
    for (const m of [settled, answered, retracted]) await writtenAgo(m.id, 6 * 60_000);
    await warmColdRooms();
    for (const m of [settled, answered, retracted]) {
      expect(await bellsNaming(m.id), m.id).toHaveLength(0);
    }
    // and core says nothing of its own in any room
    expect(chat.lines).toHaveLength(lines);
  });

  it('planted: never alerts for one a master answered by name with a promise to report back', async () => {
    const id = await chat.say(chat.bob, 'Đơn 43 lỗi thanh toán ạ');
    await expect.poll(async () => (await recorded(id)).length, { timeout: 15_000 }).toBe(1);
    await untilReceived();
    const post = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, {
      rid: chat.rid,
      thread: id,
      text: 'Em nhận rồi ạ, em kiểm tra và báo lại anh trong hôm nay.',
      answers: [(await recorded(id))[0]?.id],
      promise: { what: 'report back on order 43', dueInHours: 4 },
    });
    expect(post.status, JSON.stringify(post.body)).toBe(201);
    await writtenAgo(id, 6 * 60_000);
    await warmColdRooms();
    expect(await bellsNaming(id)).toHaveLength(0);
  });

  it('planted: a message its writer edits alerts once, its clock kept from the first version', async () => {
    const id = await chat.say(chat.bob, 'Shop không vào được trang đơn');
    await expect.poll(async () => (await recorded(id)).length, { timeout: 15_000 }).toBe(1);
    await untilReceived();
    await chat.edited(id, chat.bob, 'Shop không vào được trang đơn hàng ạ', Date.now());
    await expect.poll(async () => (await recorded(id)).length, { timeout: 15_000 }).toBe(1);
    const edits = () =>
      rows<{ id: string }>(
        sql`SELECT id FROM support_actions WHERE input->>'editOf' = ${id} AND kind = 'message_in'`,
      );
    await expect.poll(async () => (await edits()).length, { timeout: 15_000 }).toBe(1);
    await untilReceived();
    await writtenAgo(id, 7 * 60_000);
    await db.execute(
      sql`UPDATE support_actions SET created_at = ${sqlTimestamp(new Date(Date.now() - 6 * 60_000))}
           WHERE id = ${(await edits())[0]?.id}::uuid`,
    );
    await warmColdRooms();
    await warmColdRooms();
    const told = await bellsNaming(id);
    expect(told).toHaveLength(1);
    expect(told[0]?.body).toContain('for 7 min');
  });

  it('never alerts for an acknowledged one', async () => {
    const id = await chat.say(chat.bob, 'Cảm ơn nhé');
    await expect.poll(async () => (await recorded(id)).length, { timeout: 15_000 }).toBe(1);
    await untilReceived();
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, conversation_id, thread, kind, actor_kind, tool, external_id)
      SELECT room_id, project_id, conversation_id, thread, 'operation', 'session', 'react', external_id
        FROM support_actions WHERE external_id = ${id} AND kind = 'message_in'`);
    await writtenAgo(id, 6 * 60_000);
    await warmColdRooms();
    expect(await bellsNaming(id)).toHaveLength(0);
  });
});

describe('a read-back message is answered only by evidence that answers it', () => {
  const taken = (ext: string) =>
    rows<{ context: string | null }>(
      sql`SELECT input->>'context' AS context FROM support_actions
           WHERE external_id = ${ext} AND kind = 'message_in'`,
    );
  /** A member's message the record holds, and a message of the same thread the stream has not carried. */
  const earlierAndUnheard = async (writtenAgoMs: number) => {
    const earlier = await chat.say(chat.bob, 'Đơn 50 đâu rồi ạ?');
    await expect.poll(async () => (await recorded(earlier)).length, { timeout: 15_000 }).toBe(1);
    await untilReceived();
    const later = chat.wroteWhileAway(
      chat.rid,
      chat.bob,
      'Còn đơn 51 nữa ạ',
      new Date(Date.now() - writtenAgoMs),
      { tmid: earlier },
    );
    return { earlier, later };
  };
  /** A post Forge makes and records, answering the earlier message only. */
  const answerEarlier = async (earlier: string) => {
    const [row] = await recorded(earlier);
    const post = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, {
      rid: chat.rid,
      thread: earlier,
      text: 'Đơn 50 đang giao ạ.',
      answers: [row?.id],
    });
    expect(post.status, JSON.stringify(post.body)).toBe(201);
  };
  const liveCarries = async (later: string, earlier: string) => {
    await chat.resend(later, chat.bob, 'Còn đơn 51 nữa ạ', earlier);
    await chat.say(chat.bob, 'mốc');
    await w.settleMoving();
  };

  it('planted: a new message the sweep read first, under a recorded post answering an earlier one, is handed on once', async () => {
    const { earlier, later } = await earlierAndUnheard(0);
    await answerEarlier(earlier);
    await warmColdRooms();
    await liveCarries(later, earlier);
    expect(await taken(later)).toEqual([{ context: null }]);
  });

  it('planted: a message still in the reach of the stream is never taken as context, whatever bot line follows it', async () => {
    const { earlier, later } = await earlierAndUnheard(0);
    chat.wroteWhileAway(
      chat.rid,
      { userId: chat.bot.userId, username: 'supportbot' },
      'Release check: all green',
      new Date(Date.now() + 1000),
      { tmid: earlier },
    );
    await warmColdRooms();
    await liveCarries(later, earlier);
    expect(await taken(later)).toEqual([{ context: null }]);
  });

  it('planted: a message the stream missed, under a recorded post answering an earlier one, is owed and alarmed once', async () => {
    const { earlier, later } = await earlierAndUnheard(10 * 60_000);
    await answerEarlier(earlier);
    resetHearingForTest();
    await warmColdRooms();
    await untilReceived();
    await warmColdRooms();
    await warmColdRooms();
    expect(await taken(later)).toEqual([{ context: null }]);
    expect(await bellsNaming(later)).toHaveLength(1);
  });
});
