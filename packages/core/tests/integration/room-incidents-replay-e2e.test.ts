import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { api } from '../helpers/api.js';
import { createTestDevice, rows } from '../helpers/factories.js';
import { boxToken } from '../helpers/preview-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/room-incident-feedback.ts
// @direct-test-of packages/core/src/support/room-incident-record.ts
// @direct-test-of packages/core/src/support/room-incident-tell.ts
//
// ISS-2092 c12, the #SidCRM replay (REQ-138): a day shaped as that room's was, in our own words and
// with no one's data. The agent that read it records the three kinds it judged; core raises nothing
// by itself, tells the binding owner each with its quote and thread link, refuses no post, and keeps
// repeated incidents of one kind as one feedback item whose occurrences count them.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

type Incident = {
  id: string;
  signal: string;
  thread: string;
  quotes: { messageId: string | null; text: string }[];
};

const w = new SupportWorld();
let chat: StandInRocketChat;
let agent = '';
const base = () => `/api/projects/${w.projectId}/support`;
const incidents = async () =>
  (await api(w.owner, 'GET', `${base()}/room-incidents`)).body.incidents as Incident[];
const recorded = (id: string) =>
  expect
    .poll(
      async () => (await rows(sql`SELECT 1 FROM support_actions WHERE external_id = ${id}`)).length,
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0);
const post = (thread: string, text: string) =>
  api(w.owner, 'POST', `${base()}/master-posts`, { thread, rid: chat.rid, text });
const record = (signal: string, messages: string[]) =>
  api(agent, 'POST', `${base()}/room-incidents`, { rid: chat.rid, signal, messages });
const bell = (id: string) =>
  rows<{ user_id: string; body: string }>(
    sql`SELECT d.user_id, n.body FROM notification_deliveries d
          JOIN notification_delivery_members m ON m.delivery_id = d.id
          JOIN notifications n ON n.id = m.notification_id
         WHERE d.group_key = ${`room-incident:${id}`}`,
  );
const items = () =>
  rows<{ key: string; signal_key: string; n: number }>(
    sql`SELECT 'FB-' || f.fb_seq AS key, f.signal_key, count(o.id)::int AS n
          FROM feedback f JOIN feedback_occurrences o ON o.feedback_id = f.id
         WHERE f.project_id = ${w.projectId}::uuid AND f.signal_key LIKE 'room-incident:%'
         GROUP BY f.id ORDER BY f.signal_key`,
  );

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [home] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({
    rids: [chat.rid],
    masterVoice: { projects: [String(home?.slug)], readers: 'users' },
  });
  agent = await boxToken(w.ownerId, await createTestDevice(w.ownerId));
}, 120_000);

afterAll(() => w.stop());

describe('the #SidCRM replay (ISS-2092 c12)', () => {
  const ordinary: string[] = [];
  const named: Record<string, string> = {};
  let complained = '';

  it('raises the three named incidents, each quoted with a thread link to the binding owner, none on ordinary answers', async () => {
    // an ordinary exchange: an ask, the agent's answer, thanks
    const ask = await chat.say(chat.bob, 'Màn khách hàng cần thêm cột nguồn đơn.');
    await recorded(ask);
    await post(ask, 'Dạ, cột nguồn đơn đứng sau cột trạng thái được không anh?');
    const thanks = await chat.say(chat.bob, 'được, cảm ơn em', ask);
    await recorded(thanks);
    ordinary.push(ask, thanks);

    // 1: the answer was given already
    const quote = await chat.say(chat.bob, 'Gửi giúp mình báo giá tháng này.');
    await recorded(quote);
    await post(quote, 'Anh gửi giúp em danh sách sản phẩm cần báo giá nhé?');
    named.answer_already_given = await chat.say(chat.bob, 'danh sách anh gửi hôm qua rồi', quote);
    // 2: a complaint about the agent, in words no list holds
    const lane = await chat.say(chat.bob, 'Phần liên hệ làm tới đâu rồi?');
    await recorded(lane);
    complained = lane;
    named.complaint = await chat.say(chat.bob, 'giao việc mà làm chậm quá, mệt ghê', lane);
    // 3: one open question asked again, reworded
    const cols = await chat.say(chat.bob, 'Sắp xếp lại cột giúp mình.');
    await recorded(cols);
    const first = await post(cols, 'Anh chọn giúp em: cột tên trước hay cột ngày trước?');
    const again = await post(cols, 'Em hỏi lại: anh muốn cột ngày hay cột tên đứng đầu ạ?');
    for (const id of [named.answer_already_given, named.complaint]) await recorded(id);

    const before = await incidents();
    expect(before, 'core raises nothing by itself').toEqual([]);
    for (const [signal, messages] of [
      ['answer_already_given', [named.answer_already_given]],
      ['complaint', [named.complaint]],
      ['question_repeated', [String(first.body.messageId), String(again.body.messageId)]],
    ] as const) {
      const made = await record(signal, [...messages]);
      expect(made.status, JSON.stringify(made.body)).toBe(201);
    }
    const raised = await incidents();
    expect(raised.map((i) => i.signal).sort()).toEqual([
      'answer_already_given',
      'complaint',
      'question_repeated',
    ]);
    const quoted = raised.flatMap((i) => i.quotes.map((q) => q.messageId));
    for (const id of ordinary)
      expect(quoted, 'an ordinary line is quoted by none').not.toContain(id);
    for (const i of raised) {
      await expect.poll(async () => (await bell(i.id)).length, { timeout: 15_000 }).toBe(1);
      const [told] = await bell(i.id);
      expect(told?.user_id, i.signal).toBe(w.ownerId);
      expect(told?.body, i.signal).toContain(String(i.quotes[0]?.text).slice(0, 20));
      expect(told?.body, i.signal).toContain(`Thread: ${chat.serverUrl}`);
    }
  });

  it('refuses no post: the agent posts in the complaint’s thread and the room shows it', async () => {
    const out = await post(complained, 'Dạ em xin lỗi anh, phần liên hệ xong hôm nay.');
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    expect(chat.linesIn(chat.rid).map((l) => l.text)).toContain(
      'Dạ em xin lỗi anh, phần liên hệ xong hôm nay.',
    );
  });

  it('collapses repeated complaints of one kind into one feedback item with an occurrence count', async () => {
    const other = await chat.say(chat.bob, 'Còn phần kho thì sao?');
    await recorded(other);
    const twice = await chat.say(chat.bob, 'lại chậm nữa, chán thật', other);
    await recorded(twice);
    expect((await record('complaint', [twice])).status).toBe(201);
    const filed = await items();
    expect(filed.map((f) => [f.signal_key, f.n])).toEqual([
      [`room-incident:${chat.rid}:answer_already_given`, 1],
      [`room-incident:${chat.rid}:complaint`, 2],
      [`room-incident:${chat.rid}:question_repeated`, 1],
    ]);
    const said = await rows<{ said: string }>(
      sql`SELECT o.said FROM feedback_occurrences o JOIN feedback f ON f.id = o.feedback_id
           WHERE f.signal_key = ${`room-incident:${chat.rid}:complaint`}`,
    );
    for (const s of said) expect(s.said).not.toContain('chậm');
  });
});
