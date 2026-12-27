import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { namespaceFromServerUrl } from '../../src/integrations/rocketchat/index.js';
import { readRoomIncidents, roomIncidentsLine } from '../../src/masters/owed-room-incidents.js';
import { api } from '../helpers/api.js';
import { createTestDevice, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { placeMessage } from '../helpers/placed-message.js';
import { boxToken } from '../helpers/preview-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/room-incident-watch.ts
// @direct-test-of packages/core/src/support/room-incident-store.ts
// @direct-test-of packages/core/src/support/room-incident-tell.ts
// @direct-test-of packages/core/src/support/room-incident-word.ts
// @direct-test-of packages/core/src/support/room-incident-replay.ts
// @direct-test-of packages/core/src/support/room-incident-record.ts
// @direct-test-of packages/core/src/support/receiver-turn.ts
// @direct-test-of packages/core/src/support/room-incident-routes.ts
// @direct-test-of packages/core/src/support/room-incident-note.ts
// @direct-test-of packages/core/src/support/room-incident-stop.ts
// @direct-test-of packages/core/src/support/room-incident-careful.ts
// @direct-test-of packages/core/src/masters/owed-room-incidents.ts
// @direct-test-of packages/core/src/support/master-voice-post.ts
// @direct-test-of packages/core/src/support/master-post-answer.ts

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

type Line = { messageId: string | null; text: string; thread: string };
type Incident = {
  id: string;
  signal: string;
  state: string;
  pauses: boolean;
  careful: boolean;
  stop: { messageId: string; text: string | null } | null;
  thread: string;
  quotes: Line[];
  agentPosts: Line[];
  postsAnyway: Line[];
  threadLink: string | null;
  ownersTold: string[];
  word: { text: string; by: string; messageId: string | null } | null;
};

const w = new SupportWorld();
let chat: StandInRocketChat;
let agent = '';
let orgOwner = '';
const base = () => `/api/projects/${w.projectId}/support`;
const incidents = async () =>
  (await api(w.owner, 'GET', `${base()}/room-incidents`)).body.incidents as Incident[];
const quoting = async (id: string) =>
  (await incidents()).find((i) => i.quotes.some((q) => q.messageId === id));
const raised = async (id: string) => {
  await expect.poll(async () => Boolean(await quoting(id)), { timeout: 15_000 }).toBe(true);
  return (await quoting(id)) as Incident;
};
const recorded = (id: string) =>
  expect
    .poll(
      async () => (await rows(sql`SELECT 1 FROM support_actions WHERE external_id = ${id}`)).length,
      { timeout: 15_000 },
    )
    .toBeGreaterThan(0);
const post = (thread: string, text: string) =>
  api(w.owner, 'POST', `${base()}/master-posts`, { thread, rid: chat.rid, text });
const bell = (id: string) =>
  rows<{ user_id: string; delivery: string; title: string; body: string }>(
    sql`SELECT d.user_id, d.id AS delivery, n.title, n.body FROM notification_deliveries d
          JOIN notification_delivery_members m ON m.delivery_id = d.id
          JOIN notifications n ON n.id = m.notification_id
         WHERE d.group_key = ${`room-incident:${id}`} ORDER BY n.created_at`,
  );
const line = async () => roomIncidentsLine(await readRoomIncidents(w.projectId));
const record = (signal: string, messages: string[], as = agent) =>
  api(as, 'POST', `${base()}/room-incidents`, { rid: chat.rid, signal, messages });
const say = (word: Record<string, unknown>, id: string, as = w.owner) =>
  api(as, 'POST', `${base()}/room-incidents/${id}/word`, word);
const stop = (body: Record<string, unknown>, id: string, as = agent) =>
  api(as, 'POST', `${base()}/room-incidents/${id}/stop`, body);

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
  orgOwner = (await createTestUser({ verified: true })).id;
  await rows(sql`INSERT INTO organization_members (org_id, user_id, role)
    SELECT org_id, ${orgOwner}::uuid, 'owner' FROM projects WHERE id = ${w.projectId}::uuid`);
  await rows(sql`
    INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
    VALUES ('rocketchat', ${namespaceFromServerUrl(chat.serverUrl)}, ${chat.alice.userId}, 'alice', ${w.ownerId}, 'channel_email_match')`);
}, 120_000);

afterAll(() => w.stop());

describe('an answer said to be given already', () => {
  it('is an incident quoting the message, told to the owner with the thread, and pauses nothing', async () => {
    const thread = await chat.say(chat.bob, 'Giúp mình phần xuất hoá đơn với.');
    await recorded(thread);
    await post(thread, 'Anh gửi giúp em mẫu hoá đơn đang dùng nhé?');
    const id = await chat.say(chat.bob, 'anh đã gửi cho em rồi mà', thread);
    await recorded(id);
    expect((await incidents()).filter((i) => i.thread === thread)).toEqual([]);
    const made = await record('answer_already_given', [id]);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const got = await raised(id);
    expect(got).toMatchObject({ signal: 'answer_already_given', state: 'standing', pauses: false });
    expect(got.quotes).toEqual([
      expect.objectContaining({ messageId: id, text: 'anh đã gửi cho em rồi mà' }),
    ]);
    expect(got.agentPosts.map((p) => p.text)).toContain(
      'Anh gửi giúp em mẫu hoá đơn đang dùng nhé?',
    );
    await expect.poll(async () => (await bell(got.id)).length, { timeout: 15_000 }).toBe(2);
    const [told] = await bell(got.id);
    expect((await bell(got.id)).map((b) => b.user_id).sort()).toEqual([w.ownerId, orgOwner].sort());
    expect(told?.body).toContain('anh đã gửi cho em rồi mà');
    expect(told?.body).toContain(`Thread: ${chat.serverUrl}`);
    expect(await line()).toContain('never ask for it again');
  });
});

describe('a complaint about the agent (REQ-138 revision 4, ISS-2138): careful mode, never a pause', () => {
  let incident: Incident;
  let thread = '';
  let tung = '';

  it('is an incident whose thread is in careful mode: the master is told to take care there and is not told to stop', async () => {
    const id = await chat.say(chat.bob, 'Thằng này rất mệt nhé');
    thread = id;
    tung = id;
    await recorded(id);
    expect(await quoting(id)).toBeUndefined();
    expect((await record('complaint', [id])).status).toBe(201);
    incident = await raised(id);
    expect(incident).toMatchObject({
      signal: 'complaint',
      pauses: false,
      careful: true,
      stop: null,
    });
    const taught = await line();
    expect(taught).toContain(`CARE IN THREAD ${thread} OF ROOM ${chat.rid}`);
    expect(taught).toContain('Thằng này rất mệt nhé');
    expect(taught).toContain('You are not paused');
    expect(taught).not.toContain('STOP POSTING');
    expect(taught).toContain(`support/room-incidents/${incident.id}/stop`);
  });

  it('refuses and flags no post: a post in that thread goes out and is kept on no incident', async () => {
    const out = await post(thread, 'Dạ em xin lỗi anh, em đã sửa cách trả lời.');
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    expect(chat.linesIn(chat.rid).map((l) => l.text)).toContain(
      'Dạ em xin lỗi anh, em đã sửa cách trả lời.',
    );
    expect(String(out.body.note ?? '')).not.toContain('holds you stopped');
    const now = (await incidents()).find((i) => i.id === incident.id);
    expect(now?.postsAnyway).toEqual([]);
    const other = await chat.say(chat.bob, 'Một việc khác ở thread khác.');
    await recorded(other);
    const elsewhere = await post(other, 'Dạ anh, em xem ngay.');
    expect(elsewhere.status, JSON.stringify(elsewhere.body)).toBe(201);
    expect(String(elsewhere.body.note ?? '')).not.toContain(incident.id);
  });

  it('notifies the owners once however many lines join it: a second complaint line of the thread is the same incident', async () => {
    await expect.poll(async () => (await bell(incident.id)).length, { timeout: 15_000 }).toBe(2);
    const more = await chat.say(chat.bob, 'Vẫn mệt như trước', thread);
    await recorded(more);
    expect((await record('complaint', [more])).status).toBe(201);
    const same = (await incidents()).filter((i) => i.thread === thread && i.signal === 'complaint');
    expect(same).toHaveLength(1);
    expect(same[0]?.quotes.map((q) => q.messageId)).toEqual([tung, more]);
    await new Promise((r) => setTimeout(r, 1_500));
    expect((await bell(incident.id)).length).toBe(2);
  });

  it('is stopped only by an explicit stop of an owner or of the complaint’s author, said in that thread', async () => {
    const stranger = await chat.say(chat.carol, 'dừng đi', thread);
    await recorded(stranger);
    const refused = await stop({ message: stranger, word: 'dừng đi' }, incident.id);
    expect(refusalCodes(refused.body)).toEqual(['ROOM_INCIDENT_WORD_NOT_OWNERS']);

    const elsewhere = await chat.say(
      chat.alice,
      'dừng',
      await chat.say(chat.alice, 'một thread khác'),
    );
    await recorded(elsewhere);
    const wrong = await stop({ message: elsewhere, word: 'dừng' }, incident.id);
    expect(refusalCodes(wrong.body)).toEqual(['ROOM_INCIDENT_STOP_WRONG_THREAD']);
    expect((await quoting(tung))?.pauses).toBe(false);

    const owner = await chat.say(chat.alice, 'dừng', thread);
    await recorded(owner);
    const ok = await stop({ message: owner, word: 'dừng' }, incident.id);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(await quoting(tung)).toMatchObject({
      pauses: true,
      stop: { messageId: owner, text: 'dừng' },
    });
    expect(await line()).toContain(`STOP POSTING IN THREAD ${thread} OF ROOM ${chat.rid}`);
  });

  it('holds only the stopped thread: a post there is kept and flagged, a post in another thread is not', async () => {
    const held = await post(thread, 'Dạ em vẫn trả lời.');
    expect(held.status, JSON.stringify(held.body)).toBe(201);
    expect(String(held.body.note)).toContain('holds you stopped in this thread');
    const now = (await incidents()).find((i) => i.id === incident.id);
    expect(now?.postsAnyway.map((p) => p.text)).toEqual(['Dạ em vẫn trả lời.']);
    await expect
      .poll(async () => (await bell(incident.id)).map((b) => b.title), { timeout: 15_000 })
      .toContain('The agent posted while stopped in this thread');
    const other = await chat.say(chat.bob, 'Thread khác nữa.');
    await recorded(other);
    const free = await post(other, 'Dạ em trả lời ở đây.');
    expect(String(free.body.note ?? '')).not.toContain('holds you stopped');
    expect((await incidents()).find((i) => i.id === incident.id)?.postsAnyway).toHaveLength(1);
  });

  it('ends on the word of an owner or of the complaint’s author alone, and only on its own thread', async () => {
    const uncited = await say({ word: 'ok' }, incident.id, agent);
    expect(refusalCodes(uncited.body)).toEqual(['ROOM_INCIDENT_WORD_UNCITED']);
    const carols = await chat.say(chat.carol, 'cho trả lời tiếp đi', thread);
    await recorded(carols);
    const notParty = await say({ word: 'go on', message: carols }, incident.id, agent);
    expect(refusalCodes(notParty.body)).toEqual(['ROOM_INCIDENT_WORD_NOT_OWNERS']);
    expect((await quoting(tung))?.state).toBe('standing');

    const otherThread = await chat.say(chat.bob, 'Một thread khác có khiếu nại');
    await recorded(otherThread);
    expect((await record('complaint', [otherThread])).status).toBe(201);

    // the real shape of ISS-2138: the author of the quoted complaint, who owns nothing, lets the agent go on
    const authors = await chat.say(
      chat.bob,
      'ok, cho trả lời tiếp, không cần hỏi anh Chương',
      thread,
    );
    await recorded(authors);
    const ok = await say({ word: 'ok, cho trả lời tiếp', message: authors }, incident.id, agent);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(await quoting(tung)).toMatchObject({
      state: 'resumed',
      pauses: false,
      careful: false,
      word: { text: 'ok, cho trả lời tiếp', messageId: authors },
    });
    expect((await quoting(otherThread))?.state).toBe('standing');
    const taught = await line();
    expect(taught).not.toContain(`STOP POSTING IN THREAD ${thread}`);
    expect(taught).toContain('You may post in that thread again');
    const again = await say({ word: 'ok' }, incident.id);
    expect(refusalCodes(again.body)).toEqual(['ROOM_INCIDENT_RESUMED']);
  });
});

describe('ISS-2288 c47 (ISS-2248): a complaint the thread’s own master already answered is not briefed as CARE again', () => {
  it('drops CARE once a delivered post of this master follows the complaint; another project’s post or an undelivered one leaves it', async () => {
    const thread = await chat.say(chat.bob, 'Trả lời kiểu này mệt quá');
    await recorded(thread);
    expect((await record('complaint', [thread])).status).toBe(201);
    await raised(thread);
    const care = `CARE IN THREAD ${thread} OF ROOM ${chat.rid}`;
    expect(await line()).toContain(care);
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${w.projectId}::uuid`,
    );
    const later = new Date(Date.now() + 1_000).toISOString();
    // an undelivered post of this master, and a delivered post of another project's master, answer nothing here
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, external_id, created_at)
      VALUES (${room?.id}::uuid, ${w.projectId}::uuid, ${thread}, 'routed', 'session', 'master_post',
              ${JSON.stringify({ text: 'not delivered', voice: 'master' })}::jsonb, NULL, ${later}::timestamptz),
             (${room?.id}::uuid, ${w.projectId}::uuid, ${thread}, 'routed', 'session', 'master_post',
              ${JSON.stringify({ text: 'another project', voice: 'master', for: '00000000-0000-4000-8000-000000000047' })}::jsonb,
              'ext-c47-other', ${later}::timestamptz)`);
    expect(await line()).toContain(care);
    const answered = await post(thread, 'Dạ em xin lỗi, em đã đổi cách trả lời.');
    expect(answered.status, JSON.stringify(answered.body)).toBe(201);
    // red before: the master's every pass was told CARE in that thread though its post already answered it
    expect(await line()).not.toContain(care);
  });
});

describe('FB-1459: in a room a binding shares between projects, a complaint is told to its thread’s own project', () => {
  it('tells the home project while nothing places the thread, then only the project it is placed on', async () => {
    const [home] = await rows<{ org_id: string }>(
      sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
    );
    const other = await createTestProject(w.ownerId, {
      orgId: String(home?.org_id),
      name: 'Shared Room Other',
    });
    const [binding] = await rows<{ id: string; config: unknown }>(
      sql`SELECT id, config FROM integration_bindings WHERE project_id = ${w.projectId}::uuid AND config ? 'masterVoice'`,
    );
    await rows(
      sql`UPDATE integration_bindings SET config = jsonb_set(config, '{masterVoice,projects}', config->'masterVoice'->'projects' || to_jsonb((SELECT slug FROM projects WHERE id = ${other.id}::uuid))) WHERE id = ${binding?.id}::uuid`,
    );
    try {
      const thread = await chat.say(chat.bob, 'Phản hồi kiểu này chán thật');
      await recorded(thread);
      expect((await record('complaint', [thread])).status).toBe(201);
      await raised(thread);
      const care = `CARE IN THREAD ${thread} OF ROOM ${chat.rid}`;
      const told = async (project: string) =>
        roomIncidentsLine(await readRoomIncidents(project)).includes(care);
      // red before: every project the binding names was told of every thread
      expect([await told(w.projectId), await told(other.id)]).toEqual([true, false]);
      const [message] = await rows<{ id: string }>(
        sql`SELECT id FROM support_actions WHERE external_id = ${thread} AND kind = 'message_in'`,
      );
      await placeMessage(String(message?.id), [other.id]);
      expect([await told(w.projectId), await told(other.id)]).toEqual([false, true]);
    } finally {
      await rows(
        sql`UPDATE integration_bindings SET config = ${JSON.stringify(binding?.config)}::jsonb WHERE id = ${binding?.id}::uuid`,
      );
    }
  });
});

describe('a question asked again', () => {
  const FIRST = 'Anh chọn giúp em cách tính phí vận chuyển: theo cân nặng hay theo khoảng cách?';
  const AGAIN = 'Em hỏi thêm: cách tính phí vận chuyển theo cân nặng hay theo khoảng cách ạ?';

  it('is one incident however often it is repeated, and none once the person answered', async () => {
    const thread = await chat.say(chat.bob, 'Mình cần tính lại phí giao hàng.');
    await recorded(thread);
    const first = await post(thread, FIRST);
    const twice = await post(thread, AGAIN);
    expect(String(twice.body.note)).toContain('nobody has answered');
    expect(String(twice.body.note)).toContain(String(first.body.messageId));
    expect((await incidents()).filter((i) => i.thread === thread)).toEqual([]);
    const ids = [String(first.body.messageId), String(twice.body.messageId)];
    expect((await record('question_repeated', ids)).status).toBe(201);
    const third = await post(thread, `Dạ ${FIRST}`);
    await record('question_repeated', [ids[0] as string, String(third.body.messageId)]);
    const found = (await incidents()).filter((i) => i.thread === thread);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ signal: 'question_repeated', pauses: false });
    expect(found[0]?.quotes[0]?.messageId).toBe(String(first.body.messageId));
    expect(found[0]?.quotes.map((q) => q.messageId)).toEqual([
      ...ids,
      String(third.body.messageId),
    ]);

    const other = await chat.say(chat.bob, 'Còn phần kho thì sao?');
    await recorded(other);
    const ASK = 'Anh muốn trừ tồn kho lúc đặt đơn hay lúc xuất kho?';
    await post(other, ASK);
    await recorded(await chat.say(chat.bob, 'lúc xuất kho nhé', other));
    const again = await post(other, `Em xác nhận lại: ${ASK}`);
    expect(String(again.body.note ?? '')).not.toContain(`"thread":"${other}"`);
    expect((await incidents()).filter((i) => i.thread === other)).toEqual([]);
  });
});

describe('a recorded day read by meaning', () => {
  it('holds the 21/12 complaints and the reworded repeat once recorded, none on ordinary answers', async () => {
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${w.projectId}::uuid`,
    );
    const now = new Date();
    const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1);
    const at = (hhmm: string) =>
      new Date(day + (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2))) * 60_000);
    let n = 0;
    const seed = async (hhmm: string, who: 'bob' | 'agent', thread: string, text: string) => {
      const member = who === 'bob';
      const id = `day-${++n}`;
      await rows(sql`
        INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, tool, input, external_id, delivered_at, created_at)
        VALUES (${room?.id}::uuid, ${w.projectId}::uuid, ${thread}, ${member ? 'message_in' : 'routed'}, ${member ? 'member' : 'session'},
          ${member ? 'u-bob' : null}, ${member ? 'bob' : null}, ${member ? null : 'master_post'}, ${JSON.stringify({ text })}::jsonb,
          ${id}, ${member ? sqlTimestamp(at(hhmm)) : null}, ${sqlTimestamp(at(hhmm))})`);
      return id;
    };
    await seed('0901', 'bob', 'd1', 'Màn khách hàng cần thêm cột nguồn đơn.');
    await seed('0905', 'agent', 'd1', 'Anh muốn cột nguồn đơn đứng trước hay sau cột trạng thái?');
    await seed('0912', 'bob', 'd1', 'sau cột trạng thái');
    const ask1 = await seed(
      '1025',
      'agent',
      'd2',
      'Cập nhật ISS-133: khung ngăn Liên hệ đã dựng xong. Anh chọn giúp em 1a hay 1b cho tên cột, và 2a hay 2b cho thứ tự cột?',
    );
    const complaint1 = await seed('0947', 'bob', 'd2', 'Thằng này rất mệt nhé');
    const complaint2 = await seed(
      '1000',
      'bob',
      'd2',
      '@chuongld quá chán nha, giao việc cho xong bảo … mệt ghê',
    );
    await seed('1010', 'bob', 'd1', 'ok em, vậy được rồi');
    const ask2 = await seed(
      '1026',
      'agent',
      'd3',
      'Trạng thái ISS-133: em làm tiếp phần khác, riêng ngăn Liên hệ đang chờ anh chốt phương án 1a/1b và 2a/2b nhé.',
    );
    await seed('1040', 'bob', 'd3', 'kho Hà Nội và kho Đà Nẵng, đã gửi rồi nhé');
    const window = `rid=${chat.rid}&from=${at('0000').toISOString()}&to=${at('2359').toISOString()}`;
    const [before] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_room_incidents`,
    );
    const read = await api(w.owner, 'GET', `${base()}/room-incidents/replay?${window}`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.hits).toEqual([]);
    expect(read.body.read).toEqual({ members: 6, agent: 3 });
    expect((read.body.lines as { messageId: string }[]).map((l) => l.messageId)).toContain(ask2);
    expect(
      (await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM support_room_incidents`))[0]?.n,
    ).toBe(before?.n);

    // the agent reads the lines and records what it judged; the second complaint is of the first one's
    // thread, so it joins that incident (ISS-2138) and core holds two incidents, not three, none on the ordinary ones
    for (const [signal, messages] of [
      ['complaint', [complaint1]],
      ['complaint', [complaint2]],
      ['question_repeated', [ask1, ask2]],
    ] as const) {
      const made = await record(signal, [...messages]);
      expect(made.status, JSON.stringify(made.body)).toBe(201);
    }
    const after = await api(w.owner, 'GET', `${base()}/room-incidents/replay?${window}`);
    expect(
      (after.body.hits as { signal: string; at: string }[]).map((h) => [
        h.at.slice(11, 16),
        h.signal,
      ]),
    ).toEqual([
      ['10:00', 'complaint'],
      ['10:26', 'question_repeated'],
    ]);
    const wide = await api(
      w.owner,
      'GET',
      `${base()}/room-incidents/replay?rid=${chat.rid}&from=2025-01-05T00:00:00Z&to=2026-01-06T00:00:00Z`,
    );
    expect(refusalCodes(wide.body)).toEqual(['ROOM_INCIDENT_REPLAY_WINDOW']);
  });
});

describe('what core checks of a recorded incident', () => {
  it('refuses a message that is not the signal’s writer, not of the room, or too few for a repeat', async () => {
    const hello = await chat.say(chat.bob, 'Cho mình hỏi về tên cột.');
    await recorded(hello);
    const mine = await post(hello, 'Anh gửi giúp em tên cột nhé?');
    const bobs = await chat.say(chat.bob, 'ok em');
    await recorded(bobs);
    const mineId = String(mine.body.messageId);
    expect(refusalCodes((await record('complaint', [mineId])).body)).toEqual([
      'ROOM_INCIDENT_MESSAGE_WRONG_WRITER',
    ]);
    expect(refusalCodes((await record('question_repeated', [mineId, bobs])).body)).toEqual([
      'ROOM_INCIDENT_MESSAGE_WRONG_WRITER',
    ]);
    expect(refusalCodes((await record('question_repeated', [mineId])).body)).toEqual([
      'ROOM_INCIDENT_REPEAT_NEEDS_TWO',
    ]);
    expect(refusalCodes((await record('complaint', [bobs, bobs])).body)).toEqual([
      'ROOM_INCIDENT_REPEAT_NEEDS_TWO',
    ]);
    expect(refusalCodes((await record('complaint', ['no-such-message'])).body)).toEqual([
      'ROOM_INCIDENT_MESSAGE_UNKNOWN',
    ]);
    const elsewhere = await api(agent, 'POST', `${base()}/room-incidents`, {
      rid: 'nowhere',
      signal: 'complaint',
      messages: [bobs],
    });
    expect(refusalCodes(elsewhere.body)).toEqual(['ROOM_INCIDENT_ROOM_UNKNOWN']);
    expect((await incidents()).some((i) => i.quotes.some((q) => q.messageId === bobs))).toBe(false);
  });
});
