import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token is sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { widenConversationScope } from '../../src/conversations/channel-scope.js';
import { openConversation } from '../../src/conversations/store.js';
import { recordDeliveredReply } from '../../src/conversations/transcript.js';
import { db } from '../../src/db/client.js';
import { settleFailedHandled } from '../../src/support/receiver-retry.js';
import { api } from '../helpers/api.js';
import { createTestProject } from '../helpers/factories.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/actions-route.ts
// @direct-test-of packages/core/src/support/read.ts
// @direct-test-of packages/core/src/support/store.ts
// @direct-test-of packages/core/src/support/action-answers.ts
// @direct-test-of packages/core/src/support/receiver-retry.ts
// @direct-test-of packages/core/src/support/room-kind-read.ts
// @direct-test-of packages/core/src/conversations/transcript.ts

const w = new SupportWorld();
let roomId = '';

beforeAll(async () => {
  await w.start();
  await w.bind();
  roomId = String((await w.rooms())[0]?.id);
}, 120_000);

afterAll(() => w.stop());

describe("ISS-1215: a room's actions read reaches the newest actions and a window", () => {
  // FB-620: past 500 actions the read stopped at a room's oldest 500, so a daily review reached
  // nothing from its own day, and nothing said the list was cut.
  it("reads a room's newest actions in a window, saying when the limit cut it (ISS-1215)", async () => {
    const base = Date.parse('2030-01-01T00:00:00Z');
    const at = (i: number) => new Date(base + i * 1000).toISOString();
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, created_at)
      SELECT ${roomId}::uuid, ${w.projectId}::uuid, 'iss1215', 'message_in', 'member', 'member-1',
             ${at(0)}::timestamptz + make_interval(secs => i)
        FROM generate_series(0, 500) AS i`);
    const path = `/api/projects/${w.projectId}/support/rooms/${roomId}/actions`;

    const all = await api(w.owner, 'GET', path);
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    const read = all.body as { actions: { at: string }[]; truncated: boolean };
    expect(read.actions).toHaveLength(500);
    expect(read.actions.at(-1)?.at).toBe(at(500));
    expect(read.truncated).toBe(true);

    const day = await api(w.owner, 'GET', `${path}?since=${at(250)}&until=${at(260)}`);
    expect(day.status, JSON.stringify(day.body)).toBe(200);
    const window = day.body as { actions: { at: string; thread: string }[]; truncated: boolean };
    expect(window.actions.map((a) => a.at)).toEqual(
      Array.from({ length: 10 }, (_, i) => at(250 + i)),
    );
    expect(window.truncated).toBe(false);

    const malformed = await api(w.owner, 'GET', `${path}?since=yesterday`);
    expect(malformed.status).toBe(400);
    expect(JSON.stringify(malformed.body)).toContain('/since');
    const backwards = await api(w.owner, 'GET', `${path}?since=${at(260)}&until=${at(250)}`);
    expect(backwards.status).toBe(400);
    expect(JSON.stringify(backwards.body)).toContain('`until` must come after `since`');
  });
});

describe('ISS-2288 c183 (FB-1928): a refused member message is found by kind, tool and its code', () => {
  // a message refused 40P01 in a busy room was past the newest 500 and `?kind=` was refused
  it('filters before the limit cuts, says the limit, and answers JSON naming each query it does not take', async () => {
    const base = Date.parse('2031-01-01T00:00:00Z');
    const at = (i: number) => new Date(base + i * 1000).toISOString();
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, output, created_at)
      VALUES (${roomId}::uuid, ${w.projectId}::uuid, 'c183', 'refused', 'core', 'message_unhandled',
              '{"message":"M-c183","from":"lucy"}'::jsonb, '{"code":"40P01"}'::jsonb, ${at(0)}::timestamptz),
             (${roomId}::uuid, ${w.projectId}::uuid, 'c183', 'refused', 'core', 'message_unhandled',
              '{"message":"M-c183-b","from":"lucy"}'::jsonb, '{"code":"HANDLE_HAS_NO_NAME"}'::jsonb, ${at(1)}::timestamptz)`);
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, created_at)
      SELECT ${roomId}::uuid, ${w.projectId}::uuid, 'c183', 'message_in', 'member', 'member-1',
             ${at(2)}::timestamptz + make_interval(secs => i)
        FROM generate_series(0, 500) AS i`);
    const path = `/api/projects/${w.projectId}/support/rooms/${roomId}/actions`;
    type Read = { actions: { input: { message?: string } }[]; limit: number; truncated: boolean };

    const busy = await api(w.owner, 'GET', `${path}?since=${at(0)}`);
    expect(busy.status, JSON.stringify(busy.body)).toBe(200);
    expect(busy.body).toMatchObject({ limit: 500, truncated: true });
    expect(JSON.stringify(busy.body)).not.toContain('M-c183');

    for (const q of ['kind=refused&errorCode=40P01', 'tool=message_unhandled&errorCode=40P01']) {
      const found = await api(w.owner, 'GET', `${path}?${q}`);
      expect(found.status, JSON.stringify(found.body)).toBe(200);
      const read = found.body as Read;
      expect(read.actions.map((a) => a.input.message)).toEqual(['M-c183']);
      expect(read).toMatchObject({ limit: 500, truncated: false });
    }
    const byTool = (await api(w.owner, 'GET', `${path}?tool=message_unhandled&since=${at(0)}`))
      .body as Read;
    expect(byTool.actions.map((a) => a.input.message)).toEqual(['M-c183', 'M-c183-b']);

    for (const [q, at] of [
      ['kind=', '/kind'],
      ['kind=bogus', '/kind'],
      ['errorCode=40P01%20OR%201', '/errorCode'],
      ['limit=1000', '/limit'],
    ] as const) {
      const bad = await api(w.owner, 'GET', `${path}?${q}`);
      expect(bad.status, q).toBe(400);
      expect(bad.headers.get('content-type'), q).toMatch(/^application\/(problem\+)?json/);
      const refusals = (bad.body as { error?: { refusals?: { path: string }[] } }).error?.refusals;
      expect(
        (refusals ?? []).map((r) => r.path),
        `${q}: ${JSON.stringify(bad.body)}`,
      ).toContain(at);
    }
    // the day read shares the window, never the filter: a filter it would ignore is refused, not dropped
    const day = await api(w.owner, 'GET', `${path.replace(/actions$/, 'day')}?kind=refused`);
    expect(day.status, JSON.stringify(day.body)).toBe(400);
  });
});

describe("ISS-2400 c6 (FB-1597): a room's action list says whether each message was answered, apart from its filing", () => {
  const DAY = 24 * 60 * 60_000;
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const message = async (thread: string, failed: boolean) => {
    const output = {
      voiced: { projects: [w.projectId], basis: 'thread' },
      receiver: failed
        ? { state: 'failed', attempt: 2, at: ago(60_000), cause: 'the receiver turn ended failed' }
        : { state: 'placed', attempt: 1, at: ago(4 * DAY) },
    };
    const [row] = (await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, created_at)
      VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'message_in', 'member', 'u-lan', 'lan',
              ${JSON.stringify({ text: `asked in ${thread}` })}::jsonb, ${JSON.stringify(output)}::jsonb, ${`ext-${thread}`}, ${ago(4 * DAY)}::timestamptz)
      RETURNING id`)) as unknown as { id: string }[];
    return String(row?.id);
  };
  const post = (thread: string, answers?: string[]) =>
    db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, external_id, created_at)
      VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'routed', 'session', 'master_post',
              ${JSON.stringify({ text: 'done', voice: 'master', ...(answers ? { answers } : {}) })}::jsonb, ${`post-${thread}`}, ${ago(3 * DAY)}::timestamptz)`);

  it('shows a four-day-old answered message answered with no failed mark left, and its unanswered neighbour owed', async () => {
    const answered = await message('c6-a', true);
    await post('c6-a', [answered]);
    const owed = await message('c6-b', true);
    const unclear = await message('c6-c', false);
    await post('c6-c');
    await settleFailedHandled(new Date(), 2 * 60 * 60_000);
    const read = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/rooms/${roomId}/actions?since=${encodeURIComponent(ago(5 * DAY))}&until=${encodeURIComponent(ago(-60_000))}`,
    );
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const of = (id: string) =>
      (read.body as { actions: { id: string; answer: unknown; filing: unknown }[] }).actions.find(
        (a) => a.id === id,
      );
    expect(of(answered)?.answer).toMatchObject({
      state: 'answered',
      post: { messageId: 'post-c6-a' },
    });
    expect(of(answered)?.filing).toMatchObject({ state: 'not_needed' });
    expect(of(owed)?.answer).toMatchObject({ state: 'owed', pastOwedList: true });
    expect((of(owed)?.answer as { to?: string[] } | undefined)?.to).toHaveLength(1);
    expect(of(owed)?.filing).toMatchObject({ state: 'failed' });
    expect(String((of(owed)?.filing as { note?: string } | undefined)?.note)).toContain(
      'could not file this message to a project',
    );
    expect(of(unclear)?.answer).toMatchObject({
      state: 'unclear',
      post: { messageId: 'post-c6-c' },
    });
  });
});

describe('ISS-1717 c29: one read compares room sessions with old Babo per room', () => {
  const t = (s: number) => new Date(Date.parse('2030-02-01T08:00:00Z') + s * 1000).toISOString();
  async function say(conversationId: string, seq: number, role: string, s: number, door?: string) {
    const proof = door ? JSON.stringify({ door, messageId: `m${seq}` }) : null;
    await db.execute(sql`
      INSERT INTO conversation_messages (conversation_id, seq, role, content, author_key, delivery_proof, created_at)
      VALUES (${conversationId}::uuid, ${seq}, ${role}, 'the export is empty', 'MEM', ${proof}::jsonb, ${t(s)}::timestamptz)`);
  }

  const bindRooms = (...rids: string[]) =>
    db.execute(sql`
      UPDATE integration_bindings
         SET config = jsonb_set(config, '{rids}', COALESCE(config->'rids', '[]'::jsonb) || ${JSON.stringify(rids)}::jsonb)
       WHERE project_id = ${w.projectId}::uuid`);

  it('reads each room and kind from the recorded messages of the project, by the door and the handle', async () => {
    await bindRooms('RIDS', 'RIDB', 'RIDX');
    const venue = (externalId: string) => ({
      adapter: 'rocketchat' as const,
      externalId,
      shape: 'group' as const,
      projectId: w.projectId,
    });
    const session = await openConversation(venue('chat.example RIDS thr1'));
    const babo = await openConversation(venue('chat.example RIDB thr2'));
    await say(session.id, 1, 'user', 0);
    await say(session.id, 2, 'assistant', 90, 'support-reply');
    await say(babo.id, 1, 'user', 0);
    await say(babo.id, 2, 'assistant', 300, 'chat-sync');
    await say(babo.id, 3, 'assistant', 400, 'code-authored');
    const [other] = await db.execute<{ id: string }>(sql`
      INSERT INTO conversations (adapter, external_id, shape) VALUES ('rocketchat', 'chat.example RIDX thr3', 'group') RETURNING id`);
    await say(String(other?.id), 1, 'user', 0);
    await say(String(other?.id), 2, 'assistant', 10, 'support-reply');
    const unbound = await openConversation(venue('chat.example RIDUNBOUND thr7'));
    await say(unbound.id, 1, 'user', 0);
    await say(unbound.id, 2, 'assistant', 10, 'support-reply');

    const path = `/api/projects/${w.projectId}/support/room-kinds?since=${t(-60)}&until=${t(3600)}`;
    const read = await api(w.owner, 'GET', path);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const rooms = (
      read.body as {
        rooms: { room: string; kind: string; replies: number; medianReplySeconds: number }[];
      }
    ).rooms;
    expect(rooms.map((r) => [r.room, r.kind, r.replies, r.medianReplySeconds])).toEqual([
      ['RIDB', 'old_babo', 1, 300],
      ['RIDS', 'room_session', 1, 90],
    ]);
    expect(
      (read.body as { definitions: Record<string, string> }).definitions.ownerCorrection,
    ).toContain('grants.owner');
    expect(
      (read.body as { assistantRows: { room: string; door: string; rows: number }[] })
        .assistantRows,
    ).toEqual([
      { room: 'RIDB', door: 'chat-sync', rows: 1 },
      { room: 'RIDB', door: 'code-authored', rows: 1 },
      { room: 'RIDS', door: 'support-reply', rows: 1 },
    ]);
    const backwards = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/room-kinds?since=${t(60)}&until=${t(0)}`,
    );
    expect(backwards.status).toBe(400);
  });

  it("reads a thread several projects' handles share only under the project the receiver placed it on, and a doorless transcript reply as old Babo", async () => {
    await bindRooms('RIDSH', 'RIDT');
    const other = (await createTestProject(w.ownerId, { name: 'Other desk' })).id;
    const venue = (externalId: string) => ({
      adapter: 'rocketchat' as const,
      externalId,
      shape: 'group' as const,
      projectId: w.projectId,
    });
    const theirs = await openConversation(venue('chat.example RIDSH thr4'));
    const ours = await openConversation(venue('chat.example RIDSH thr5'));
    for (const c of [theirs, ours]) await widenConversationScope(c.id, [other]);
    await say(theirs.id, 1, 'user', 0);
    await say(theirs.id, 2, 'assistant', 20, 'support-reply');
    await say(ours.id, 1, 'user', 0);
    await say(ours.id, 2, 'assistant', 50, 'support-reply');
    for (const [c, project] of [
      [theirs.id, other],
      [ours.id, w.projectId],
    ] as const) {
      await db.execute(sql`
        INSERT INTO conversation_nodes (conversation_id, kind, state, statement, visibility, born_message_id, project_id)
        SELECT ${c}::uuid, 'wait', 'open', 'the export is empty', 'group', m.id, ${project}::uuid
          FROM conversation_messages m WHERE m.conversation_id = ${c}::uuid AND m.seq = 1`);
    }
    const transcribed = await openConversation(venue('chat.example RIDT thr6'));
    await say(transcribed.id, 1, 'user', 0);
    await db.execute(sql`
      INSERT INTO conversation_messages (conversation_id, seq, role, content, delivery_proof, created_at)
      VALUES (${transcribed.id}::uuid, 2, 'assistant', 'Done.', ${JSON.stringify({ messageId: 'rc-1', deliveryKey: 'k1' })}::jsonb, ${t(70)}::timestamptz)`);
    await recordDeliveredReply({
      conversationId: transcribed.id,
      projectId: w.projectId,
      text: 'Done again.',
      receipt: { messageId: 'rc-2' },
      screened: { proof: { door: 'chat-sync' } } as never,
    });
    const [kept] = await db.execute<{ door: string | null }>(sql`
      SELECT delivery_proof->>'door' AS door FROM conversation_messages WHERE external_id = 'rc-2'`);
    expect(kept?.door).toBe('chat-sync');

    const read = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/room-kinds?since=${t(-60)}&until=${t(3600)}`,
    );
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const rooms = (
      read.body as { rooms: { room: string; kind: string; medianReplySeconds: number | null }[] }
    ).rooms.filter((r) => r.room === 'RIDSH' || r.room === 'RIDT');
    expect(rooms.map((r) => [r.room, r.kind, r.medianReplySeconds])).toEqual([
      ['RIDSH', 'room_session', 50],
      ['RIDT', 'old_babo', 70],
    ]);
  });
});
