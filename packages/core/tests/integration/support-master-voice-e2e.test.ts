import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice.ts
// @direct-test-of packages/core/src/support/master-voice-post.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/master-context.ts
// @direct-test-of packages/core/src/support/inbound.ts
//
// ISS-1885 (REQ-128): a binding naming `masterVoice` has its rooms voiced by its project's master. Core
// records the message and wakes the master (no owner is named, no room session runs), the relay is
// closed there by name, the master posts as the room's account without a core count or owner check,
// and the master reads the thread's root, what it quotes and the other groups before it answers.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let slug = '';

const get = (path: string) => api(w.owner, 'GET', `/api/projects/${w.projectId}/support/${path}`);
const post = (body: unknown) =>
  api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, body);
const lines = (thread: string) =>
  chat
    .linesIn(chat.rid)
    .filter((l) => l.tmid === thread)
    .map((l) => l.text);
const recorded = (id: string) =>
  rows<{ output: { voiced?: { projects: string[] }; owner?: unknown } | null }>(
    sql`SELECT output FROM support_actions WHERE external_id = ${id} AND kind = 'message_in'`,
  );

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({
    rids: [chat.rid],
    support: { readers: 'users' },
    masterVoice: { projects: [slug] },
  });
}, 120_000);

afterAll(() => w.stop());

describe('a room voiced by its project master', () => {
  it('records a message with the masters it wakes and names no owner, and no session answers', async () => {
    const id = await chat.say(chat.bob, 'Phiếu của mình bị mất trường ghi chú.');
    await expect.poll(async () => (await recorded(id)).length, { timeout: 15_000 }).toBe(1);
    const [row] = await recorded(id);
    expect(row?.output?.voiced?.projects).toEqual([w.projectId]);
    expect(row?.output).not.toHaveProperty('owner');
    expect(chat.linesIn(chat.rid)).toEqual([]);
    const [room] = await rows<{ session_id: string | null }>(
      sql`SELECT session_id FROM support_rooms WHERE rid = ${chat.rid}`,
    );
    expect(room?.session_id).toBeNull();
  });

  it('refuses the relay by name, and lets the master post twice in a thread', async () => {
    const thread = await chat.say(chat.bob, 'Đơn 123 chưa thấy hàng.');
    await expect.poll(async () => (await recorded(thread)).length, { timeout: 15_000 }).toBe(1);
    const tell = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-tells`, {
      thread,
      rid: chat.rid,
      facts: 'Đơn đã giao hôm nay.',
    });
    expect(refusalCodes(tell.body)).toContain('SUPPORT_RELAY_CLOSED');
    const first = await post({ thread, rid: chat.rid, text: 'Đơn 123 đã giao sáng nay.' });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const second = await post({
      thread,
      rid: chat.rid,
      text: 'Mình vừa kiểm lại: hàng tới nơi lúc 9 giờ.',
    });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(lines(thread)).toHaveLength(2);
  });
});

describe('an edited message', () => {
  it('is taken once per version, beside the message it corrects, and a redelivery adds nothing', async () => {
    const id = await chat.say(chat.bob, 'Đơn 777 giao chưa?');
    await expect.poll(async () => (await recorded(id)).length, { timeout: 15_000 }).toBe(1);
    const at = Date.now();
    await chat.edited(id, chat.bob, 'Đơn 778 giao chưa?', at);
    await chat.edited(id, chat.bob, 'Đơn 778 giao chưa?', at);
    await chat.edited(id, chat.bob, 'Đơn 779 giao chưa?', at + 1000);
    const versions = async () =>
      rows<{ external_id: string; text: string; edit_of: string | null }>(
        sql`SELECT external_id, input->>'text' AS text, input->>'editOf' AS edit_of FROM support_actions
             WHERE kind = 'message_in' AND (external_id = ${id} OR external_id LIKE ${`${id}@%`})
             ORDER BY created_at`,
      );
    await expect.poll(async () => (await versions()).length, { timeout: 15_000 }).toBe(3);
    const got = await versions();
    expect(got.map((r) => r.text)).toEqual([
      'Đơn 777 giao chưa?',
      'Đơn 778 giao chưa?',
      'Đơn 779 giao chưa?',
    ]);
    expect(got.map((r) => r.edit_of)).toEqual([null, id, id]);
  });
});

describe('what the master reads before it answers', () => {
  it('shows the thread root, the message a line quotes and the project other records', async () => {
    const root = await chat.say(chat.alice, 'Báo cáo tháng 11 xuất ra thiếu cột phí.');
    const reply = await chat.say(chat.bob, 'Em gửi file mẫu ở trên rồi.', root);
    const quoting = await chat.sayIn(chat.rid, chat.alice, 'Cột này đây', root, reply);
    await expect.poll(async () => (await recorded(quoting)).length, { timeout: 15_000 }).toBe(1);
    const read = await get(`context?rid=${chat.rid}&thread=${root}`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const body = read.body as {
      root: { text: string } | null;
      quoted: { id: string; text: string; from: string }[];
    };
    expect(body.root?.text).toContain('thiếu cột phí');
    expect(body.quoted.map((q) => q.id)).toEqual([reply]);
    expect(body.quoted[0]?.text).toContain('file mẫu');
  });

  it('reads back a member role a master wrote in this room', async () => {
    const put = await api(
      w.owner,
      'PUT',
      `/api/projects/${w.projectId}/support/channels/${chat.rid}/members/${chat.alice.username}`,
      { roles: ['product'], askFor: 'Customer Request' },
    );
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const read = await get('context');
    const records = (read.body as { records: { rid: string; members: { username: string }[] }[] })
      .records;
    expect(read.status).toBe(200);
    expect(records.flatMap((r) => r.members.map((m) => m.username))).toContain(chat.alice.username);
  });

  it('refuses a room the project does not reach, by name', async () => {
    const read = await get('context?rid=nowhere&thread=abc');
    expect(read.status).toBe(404);
    expect(refusalCodes(read.body)).toContain('SUPPORT_ROOM_UNKNOWN');
  });
});

describe('a master opens a thread in a room its project binds (FB-1130)', () => {
  it('posts at the room with no thread, and the post is the thread it opened', async () => {
    const opened = await post({
      rid: chat.rid,
      text: 'Chị Thuần ơi, bản sửa này duyệt giúp em nhé?',
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const thread = String((opened.body as { thread: string }).thread);
    expect(thread).toBe((opened.body as { messageId: string }).messageId);
    const again = await post({ rid: chat.rid, thread, text: 'Em chờ chị trả lời để triển khai.' });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
  });
});
