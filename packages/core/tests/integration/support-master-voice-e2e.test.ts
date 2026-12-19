import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { createTestFeedback, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/cases/repoint.ts
// @direct-test-of packages/core/src/support/case-repoint.ts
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
    masterVoice: { projects: [slug], readers: 'users' },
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
    expect(read.status).toBe(200);
    const here = (
      read.body as {
        records: {
          rid: string;
          members: { username: string; roles: string[]; askFor: string | null }[];
        }[];
      }
    ).records.find((r) => r.rid === chat.rid);
    const alice = here?.members.find((m) => m.username === chat.alice.username);
    expect(alice?.roles).toEqual(['product']);
    expect(alice?.askFor).toBe('Customer Request');
  });

  it('lists the feedback a thread names though it never filed it, with its files', async () => {
    const ownerId = String(w.ownerId);
    await createTestFeedback(w.projectId, ownerId, 6201);
    await rows(sql`
      INSERT INTO feedback_attachments (project_id, feedback_id, name, mime, size, storage_path, flagged, uploaded_by)
      SELECT project_id, id, 'mockup-37.png', 'image/png', 12, 'feedback/x/mockup-37.png', false, reported_by
        FROM feedback WHERE project_id = ${w.projectId}::uuid AND fb_seq = 6201`);
    const root = await chat.say(chat.alice, 'Gửi lại mockup cho FB-6201 giúp em.');
    await expect.poll(async () => (await recorded(root)).length, { timeout: 15_000 }).toBe(1);
    const read = await get(`context?rid=${chat.rid}&thread=${root}`);
    const linked = (read.body as { linked: { key: string; files: { name: string }[] }[] }).linked;
    expect(linked.find((l) => l.key === 'FB-6201')?.files.map((f) => f.name)).toEqual([
      'mockup-37.png',
    ]);
  });

  it('lists what the master names in its own post, and the dev item of a beta key the beta port paired (ISS-1885 round 3)', async () => {
    const ownerId = String(w.ownerId);
    await createTestFeedback(w.projectId, ownerId, 6202);
    await createTestFeedback(w.projectId, ownerId, 6203);
    await rows(sql`
      INSERT INTO beta_port_pairs (beta_issue_id, beta_key, beta_project_slug, dev_feedback_id)
      SELECT 'beta-issue-626', 'ISS-626', ${slug}, id FROM feedback
       WHERE project_id = ${w.projectId}::uuid AND fb_seq = 6203`);
    const root = await chat.say(chat.alice, 'Việc ISS-626 đã xong chưa?');
    await expect.poll(async () => (await recorded(root)).length, { timeout: 15_000 }).toBe(1);
    const posted = await post({ thread: root, rid: chat.rid, text: 'Mình xem FB-6202 trước nhé.' });
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    const read = await get(`context?rid=${chat.rid}&thread=${root}`);
    const keys = (read.body as { linked: { key: string }[] }).linked.map((l) => l.key);
    expect(keys).toContain('FB-6202');
    expect(keys).toContain('FB-6203');
  });

  it('leaves the threads core writes under out of a group read, so a member thread is not pushed out', async () => {
    const { recentThreadsNamed } = await import('../../src/support/room-reads.js');
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid}`,
    );
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, kind, tool, thread, input, actor_kind, created_at)
      SELECT ${room?.id}::uuid, ${w.projectId}::uuid, 'routed', 'stall_wake', t, '{}'::jsonb, 'core', now() + interval '1 hour'
        FROM unnest(ARRAY['stall-aaa', 'stall-bbb', 'check-room-session', 'top', 'replay_missed', 'question-6ae8-1', 'question-6a59-1']) AS t`);
    // the very list the master's context door skips (round 3: question threads and the replay marker crowded it)
    const { SYNTHETIC_THREADS: skip } = await import('../../src/support/master-context.js');
    const kept = (await recentThreadsNamed(String(room?.id), 100, undefined, skip)).map(
      (t) => t.thread,
    );
    expect(kept.length).toBeGreaterThan(0);
    for (const t of [
      'stall-aaa',
      'stall-bbb',
      'check-room-session',
      'top',
      'replay_missed',
      'question-6ae8-1',
      'question-6a59-1',
    ])
      expect(kept).not.toContain(t);
    const all = (await recentThreadsNamed(String(room?.id), 100)).map((t) => t.thread);
    expect(all).toContain('stall-aaa');
  });

  it('shows the own thread of a shared room even when newer threads crowd it out', async () => {
    // the group read keeps a project's own thread before it cuts the newest (judge, 85fd3b2aa1)
    const { recentThreadsNamed } = await import('../../src/support/room-reads.js');
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid}`,
    );
    const all = await recentThreadsNamed(String(room?.id), 100);
    const oldest = all[all.length - 1];
    expect(all.length).toBeGreaterThan(2);
    const only = await recentThreadsNamed(String(room?.id), 1, [String(oldest?.thread)]);
    expect(only.map((t) => t.thread)).toEqual([oldest?.thread]);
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

describe('a converted room reads as its binding says', () => {
  it("is healthy with no session, and its readers are the binding's", async () => {
    await rows(sql`
      UPDATE integration_bindings SET config = jsonb_set(config, '{masterVoice,readers}', '"team"')
       WHERE connection_id = ${w.rcConnectionId}::uuid AND config ? 'masterVoice'`);
    const root = await chat.say(chat.alice, 'Một câu hỏi nội bộ.');
    await expect.poll(async () => (await recorded(root)).length, { timeout: 15_000 }).toBe(1);
    const read = await get(`context?rid=${chat.rid}&thread=${root}`);
    expect((read.body as { readers: string }).readers).toBe('team');
    const list = await get('rooms');
    const room = (
      list.body as {
        rooms?: { rid: string; health: { healthy: boolean; causes: { code: string }[] } }[];
      }
    ).rooms?.find((r) => r.rid === chat.rid);
    expect(room).toBeDefined();
    expect(room?.health.causes.map((c) => c.code)).not.toContain('SESSION_NOT_LISTENING');
  });

  it('carries the cases its agent held to the master, leaves owner and asker waits, and a second run moves nothing', async () => {
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid}`,
    );
    const seed = async (title: string, state: string, on: string | null) => {
      const [c] = await rows<{ id: string }>(sql`
        INSERT INTO cases (project_id, title, state, opened_by_role, waiting_on_role, waiting_on_project_id)
        VALUES (${w.projectId}::uuid, ${title}, ${state}, 'room_agent', ${on},
                ${on ? sql`${w.projectId}::uuid` : sql`NULL`})
        RETURNING id`);
      await rows(sql`
        INSERT INTO support_actions (room_id, project_id, kind, tool, thread, output, actor_kind)
        VALUES (${room?.id}::uuid, ${w.projectId}::uuid, 'operation', 'case_say', 't1',
                ${JSON.stringify({ case: c?.id })}::jsonb, 'session')`);
      return String(c?.id);
    };
    const onAgent = await seed('waits on the room agent', 'waiting', 'room_agent');
    const openOne = await seed('open', 'open', null);
    const onOwner = await seed('waits on the owner', 'waiting', 'owner');
    const onAsker = await seed('waits on the asker', 'waiting', 'asker');
    const { repointVoicedRoomCases } = await import('../../src/support/case-repoint.js');
    const { casesOwedMaster } = await import('../../src/cases/owed.js');
    expect(await repointVoicedRoomCases()).toBe(2);
    const state = (id: string) =>
      rows<{ state: string; waiting_on_role: string | null; messages: number }>(
        sql`SELECT state, waiting_on_role, last_seq AS messages FROM cases WHERE id = ${id}::uuid`,
      );
    expect((await state(onAgent))[0]).toMatchObject({
      state: 'waiting',
      waiting_on_role: 'master',
    });
    expect((await state(openOne))[0]).toMatchObject({ state: 'open' });
    expect((await state(onOwner))[0]).toMatchObject({ waiting_on_role: 'owner', messages: 0 });
    expect((await state(onAsker))[0]).toMatchObject({ waiting_on_role: 'asker', messages: 0 });
    const owed = (await casesOwedMaster(w.projectId)).map((c) => c.id);
    expect(owed).toContain(onAgent);
    expect(owed).toContain(openOne);
    expect(owed).not.toContain(onOwner);
    expect(owed).not.toContain(onAsker);
    const before = (await state(onAgent))[0]?.messages;
    expect(await repointVoicedRoomCases()).toBe(0);
    expect((await state(onAgent))[0]?.messages).toBe(before);
  });
  it('leaves a case the master put in wait on the room agent where it is, across two sweeps (ISS-1885 round 3)', async () => {
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid}`,
    );
    const [c] = await rows<{ id: string }>(sql`
      INSERT INTO cases (project_id, title, state, opened_by_role, waiting_on_role, waiting_on_project_id, last_seq)
      VALUES (${w.projectId}::uuid, 'master asks the ops agent', 'waiting', 'room_agent', 'room_agent', ${w.projectId}::uuid, 2)
      RETURNING id`);
    await rows(sql`
      INSERT INTO case_messages (case_id, seq, author_role, author_project_id, move, body) VALUES
        (${c?.id}::uuid, 1, 'room_agent', ${w.projectId}::uuid, 'say', 'the agent spoke'),
        (${c?.id}::uuid, 2, 'master', ${w.projectId}::uuid, 'wait', 'the master waits on the room agent')`);
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, kind, tool, thread, output, actor_kind)
      VALUES (${room?.id}::uuid, ${w.projectId}::uuid, 'operation', 'case_say', 't2',
              ${JSON.stringify({ case: c?.id })}::jsonb, 'session')`);
    const { repointVoicedRoomCases } = await import('../../src/support/case-repoint.js');
    await repointVoicedRoomCases();
    await repointVoicedRoomCases();
    const [after] = await rows<{ waiting_on_role: string; last_seq: number }>(
      sql`SELECT waiting_on_role, last_seq FROM cases WHERE id = ${c?.id}::uuid`,
    );
    expect(after).toMatchObject({ waiting_on_role: 'room_agent', last_seq: 2 });
  });
  it("leaves a case another room's agent spoke in last where it is, however often the sweep runs (ISS-1885 BC-14)", async () => {
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid}`,
    );
    // the room whose agent still lives: its own binding, which names no masterVoice
    const [agentBinding] = await rows<{ id: string }>(sql`
      INSERT INTO integration_bindings (connection_id, project_id, provider, role, config, label)
      SELECT b.connection_id, b.project_id, b.provider, b.role, '{}'::jsonb, 'agent-elsewhere'
        FROM integration_bindings b JOIN support_rooms r ON r.binding_id = b.id
       WHERE r.id = ${room?.id}::uuid
      RETURNING id`);
    await rows(sql`
      INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, kind, principal_user_id)
      SELECT project_id, ${agentBinding?.id}::uuid, connection_id, 'OPSELSEWHERE', 'agent', principal_user_id
        FROM support_rooms WHERE id = ${room?.id}::uuid`);
    const [other] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = 'OPSELSEWHERE'`,
    );
    const [c] = await rows<{ id: string }>(sql`
      INSERT INTO cases (project_id, title, state, opened_by_role, waiting_on_role, waiting_on_project_id)
      VALUES (${w.projectId}::uuid, 'the ops agent holds it', 'waiting', 'room_agent', 'room_agent', ${w.projectId}::uuid)
      RETURNING id`);
    const said = (roomId: string | undefined, at: string) =>
      rows(sql`
        INSERT INTO support_actions (room_id, project_id, kind, tool, thread, output, actor_kind, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, 'operation', 'case_say', 't9',
                ${JSON.stringify({ case: c?.id })}::jsonb, 'session', ${at}::timestamptz)`);
    await said(room?.id, '2026-12-17T14:00:00Z');
    await said(other?.id, '2026-12-17T14:01:20Z');
    const { repointVoicedRoomCases } = await import('../../src/support/case-repoint.js');
    await repointVoicedRoomCases();
    await repointVoicedRoomCases();
    const [after] = await rows<{ waiting_on_role: string; last_seq: number }>(
      sql`SELECT waiting_on_role, last_seq FROM cases WHERE id = ${c?.id}::uuid`,
    );
    expect(after).toMatchObject({ waiting_on_role: 'room_agent', last_seq: 0 });
    // the same case, said in by the voiced room last, is its master's
    await said(room?.id, '2026-12-17T14:02:00Z');
    await repointVoicedRoomCases();
    const [moved] = await rows<{ waiting_on_role: string }>(
      sql`SELECT waiting_on_role FROM cases WHERE id = ${c?.id}::uuid`,
    );
    expect(moved?.waiting_on_role).toBe('master');
    await rows(sql`DELETE FROM support_actions WHERE room_id = ${other?.id}::uuid`);
    await rows(sql`DELETE FROM support_rooms WHERE id = ${other?.id}::uuid`);
    await rows(sql`DELETE FROM integration_bindings WHERE id = ${agentBinding?.id}::uuid`);
  });
  it('drains the cases of a room switched after boot at the next sweep, not at its next message (ISS-1885 BC-14)', async () => {
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid}`,
    );
    const { recoverLostWork } = await import('../../src/support/index.js');
    await recoverLostWork(); // the boot sweep, which an old once-per-boot flag spends here
    const [c] = await rows<{ id: string }>(sql`
      INSERT INTO cases (project_id, title, state, opened_by_role, waiting_on_role, waiting_on_project_id)
      VALUES (${w.projectId}::uuid, 'asked just before the switch', 'waiting', 'room_agent', 'room_agent', ${w.projectId}::uuid)
      RETURNING id`);
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, kind, tool, thread, output, actor_kind)
      VALUES (${room?.id}::uuid, ${w.projectId}::uuid, 'operation', 'case_say', 't10',
              ${JSON.stringify({ case: c?.id })}::jsonb, 'session')`);
    await recoverLostWork();
    const [after] = await rows<{ waiting_on_role: string }>(
      sql`SELECT waiting_on_role FROM cases WHERE id = ${c?.id}::uuid`,
    );
    expect(after?.waiting_on_role).toBe('master');
  });
  it("does not hand a master's answer to the room agent when the binding is switched back (ISS-1885 BC-14 rollback)", async () => {
    const [room] = await rows<{ id: string; binding_id: string }>(
      sql`SELECT id, binding_id FROM support_rooms WHERE rid = ${chat.rid}`,
    );
    const [c] = await rows<{ id: string }>(sql`
      INSERT INTO cases (project_id, title, state, opened_by_role, last_seq)
      VALUES (${w.projectId}::uuid, 'answered while voiced', 'open', 'room_agent', 1) RETURNING id`);
    await rows(sql`
      INSERT INTO case_messages (case_id, seq, author_role, author_project_id, move, body)
      VALUES (${c?.id}::uuid, 1, 'master', ${w.projectId}::uuid, 'say', 'the answer')`);
    const [conv] = await rows<{ id: string }>(sql`
      INSERT INTO conversations (adapter, external_id, shape) VALUES ('web', ${`rollback-${c?.id}`}, 'direct') RETURNING id`);
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, kind, tool, thread, conversation_id, output, actor_kind, created_at)
      VALUES (${room?.id}::uuid, ${w.projectId}::uuid, 'operation', 'case_say', 't11', ${conv?.id}::uuid,
              ${JSON.stringify({ case: c?.id })}::jsonb, 'session', now() - interval '1 hour')`);
    const { sweepStrandedAnswers } = await import('../../src/support/case-answer-sweep.js');
    await sweepStrandedAnswers();
    const [held] = await rows<{ config: Record<string, unknown> }>(
      sql`SELECT config FROM integration_bindings WHERE id = ${room?.binding_id}::uuid`,
    );
    const voice = held?.config.masterVoice;
    await rows(
      sql`UPDATE integration_bindings SET config = config - 'masterVoice' WHERE id = ${room?.binding_id}::uuid`,
    );
    try {
      const handedNow = await sweepStrandedAnswers();
      expect(handedNow).toBe(0);
      const handed = await rows(
        sql`SELECT 1 FROM support_actions WHERE tool = 'case_answered' AND kind = 'message_in' AND room_id = ${room?.id}::uuid`,
      );
      expect(handed).toHaveLength(0);
    } finally {
      await rows(
        sql`UPDATE integration_bindings SET config = config || jsonb_build_object('masterVoice', ${JSON.stringify(voice)}::jsonb) WHERE id = ${room?.binding_id}::uuid`,
      );
    }
  });
  it('hands no case answer to a voiced room: the master answers the thread itself (ISS-1885 round 3)', async () => {
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid}`,
    );
    const [c] = await rows<{ id: string }>(sql`
      INSERT INTO cases (project_id, title, state, opened_by_role, last_seq)
      VALUES (${w.projectId}::uuid, 'answered by the master', 'open', 'room_agent', 1) RETURNING id`);
    await rows(sql`
      INSERT INTO case_messages (case_id, seq, author_role, author_project_id, move, body)
      VALUES (${c?.id}::uuid, 1, 'master', ${w.projectId}::uuid, 'say', 'the answer')`);
    const [conv] = await rows<{ id: string }>(sql`
      INSERT INTO conversations (adapter, external_id, shape) VALUES ('web', ${`answer-${c?.id}`}, 'direct') RETURNING id`);
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, kind, tool, thread, conversation_id, output, actor_kind)
      VALUES (${room?.id}::uuid, ${w.projectId}::uuid, 'operation', 'case_say', 't3', ${conv?.id}::uuid,
              ${JSON.stringify({ case: c?.id })}::jsonb, 'session')`);
    const { tellCaseAnswer } = await import('../../src/support/case-answer.js');
    expect(await tellCaseAnswer({ caseId: String(c?.id), seq: 1 })).toBe(false);
    const noted = await rows<{ kind: string }>(
      sql`SELECT kind FROM support_actions WHERE tool = 'case_answered' AND room_id = ${room?.id}::uuid AND input->>'case' = ${String(c?.id)}`,
    );
    // no note reaches the room: the answer is only entered as taken by its master, so a rollback hands none
    expect(noted.map((n) => n.kind)).toEqual(['operation']);
  });
});
