import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { withReadMemo } from '../../src/db/read-memo.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { ROCKETCHAT_IMAGE_CAPS } from '../../src/integrations/rocketchat/index.js';
import { roomAsksLine } from '../../src/masters/owed-room-asks.js';
import { PUSHED_FLOOR, pushedContextOf } from '../../src/support/master-voice-push.js';
import { api } from '../helpers/api.js';
import { createTestFeedback, rows } from '../helpers/factories.js';
import { placeMessage } from '../helpers/placed-message.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-push.ts
// @direct-test-of packages/core/src/masters/owed-room-asks.ts
// @direct-test-of packages/core/src/support/master-voice.ts
// @direct-test-of packages/core/src/support/store.ts
// @direct-test-of packages/core/src/support/pushed-tree.ts
// @direct-test-of packages/core/src/conversations/receiver-reads.ts
//
// ISS-1885 (REQ-128, roto 2026-12-18): a voiced master is handed the thread's context with each message, never
// left to pull it. The SidCRM case of 10:40Z (a file attached to the linked feedback after the member's
// message) and of 10:27Z (a member's "1a 2a 3a 4a" earlier in the thread) must both be in what it is woken with.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let roomId = '';
const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

async function seed(o: {
  thread: string;
  text: string;
  at: Date;
  kind?: 'message_in' | 'master_post';
  key?: string;
}): Promise<void> {
  if ((o.kind ?? 'message_in') === 'message_in') {
    await rows(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, external_id, delivered_at, created_at)
          VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${o.thread}, 'message_in', 'member', ${o.key ?? 'u-bob'}, ${(o.key ?? 'u-bob').replace(/^u-/, '')},
                  ${JSON.stringify({ text: o.text })}::jsonb, ${`ext-${o.text}`}, ${sqlTimestamp(o.at)}, ${sqlTimestamp(o.at)})`,
    );
  } else {
    await rows(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
          VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${o.thread}, 'routed', 'session', 'master_post', ${JSON.stringify({ text: o.text, voice: 'master' })}::jsonb, ${sqlTimestamp(o.at)})`,
    );
  }
}

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [home] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({
    rids: [chat.rid],
    support: { readers: 'users' },
    masterVoice: { projects: [String(home?.slug)] },
  });
  const [r] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${w.projectId}::uuid`,
  );
  roomId = String(r?.id);
}, 120_000);

afterAll(() => w.stop());

describe('the context handed to a voiced master with a message', () => {
  it('lists a file attached to the linked feedback after the member message, and the answer given earlier', async () => {
    const thread = 'tPush';
    await seed({ thread, text: 'ANSWER 1a 2a 3a 4a', at: ago(120 * MIN) });
    await seed({ thread, text: 'Đã gửi 3 file đính kèm', at: ago(60 * MIN) });
    const fb = await createTestFeedback(w.projectId, w.ownerId, 65);
    const [f] = await rows<{ id: string }>(
      sql`SELECT id FROM feedback WHERE project_id = ${w.projectId}::uuid AND fb_seq = 65`,
    );
    await rows(
      sql`INSERT INTO support_feedback_links (feedback_id, room_id, project_id, thread, last_phase)
          VALUES (${f?.id}::uuid, ${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'new')`,
    );
    await rows(
      sql`INSERT INTO feedback_attachments (project_id, feedback_id, name, mime, size, storage_path, flagged, uploaded_by, created_at)
          VALUES (${w.projectId}::uuid, ${f?.id}::uuid, 'dinh-chinh-sau.png', 'image/png', 10, 'x/y', false, ${w.ownerId}::uuid, ${sqlTimestamp(ago(30 * MIN))})`,
    );
    await rows(
      sql`INSERT INTO support_room_decisions (project_id, feedback_id, key, value, decided_by)
          VALUES (${w.projectId}::uuid, ${f?.id}::uuid, 'scope', '1a', 'bob')`,
    );

    const pushed = await pushedContextOf(w.projectId, chat.rid, thread);
    expect(pushed.posts.map((p) => p.text)).toContain('ANSWER 1a 2a 3a 4a');
    const item = pushed.linked.find((l) => l.key === fb);
    expect(item?.files.map((x) => x.name)).toEqual(['dinh-chinh-sau.png']);
    expect(item?.files[0]?.attachedAt).toBeTruthy();
    expect(pushed.decisions).toEqual([
      expect.objectContaining({ item: fb, key: 'scope', value: '1a' }),
    ]);

    // and it is what the master's wake line carries
    const line = roomAsksLine([
      {
        id: 'a1',
        rid: chat.rid,
        thread,
        question: 'còn thiếu gì?',
        sinceMs: MIN,
        heard: { author: 'bob', messageId: 'm', edit: false, pushed },
      },
    ]);
    expect(line).toContain('dinh-chinh-sau.png');
    expect(line).toContain('ANSWER 1a 2a 3a 4a');
    expect(line).toContain('scope = 1a');
  });

  it('starts after the master last post but never shows fewer than the floor', async () => {
    const thread = 'tFloor';
    for (let i = 0; i < 12; i++) {
      await seed({ thread, text: `turn ${i}`, at: ago((200 - i) * MIN) });
    }
    await seed({ thread, text: 'master spoke', kind: 'master_post', at: ago(100 * MIN) });
    await seed({ thread, text: 'after one', at: ago(90 * MIN) });
    await seed({ thread, text: 'after two', at: ago(80 * MIN) });
    const pushed = await pushedContextOf(w.projectId, chat.rid, thread);
    expect(pushed.posts.length).toBe(PUSHED_FLOOR);
    expect(pushed.posts.map((p) => p.text)).toContain('after two');
    expect(pushed.posts.map((p) => p.text)).not.toContain('turn 0');
  });

  it('names a message picture to the master, and a door fetches it under the room image caps', async () => {
    const PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    const posted = await chat.sayWithImages(chat.alice, 'màn hình lỗi', [
      { name: 'loi.png', mime: 'image/png', bytes: PNG },
      {
        name: 'huge.png',
        mime: 'image/png',
        bytes: Buffer.alloc(ROCKETCHAT_IMAGE_CAPS.bytes + 1, 1),
      },
    ]);
    const thread = posted.id;
    await expect
      .poll(async () => (await pushedContextOf(w.projectId, chat.rid, thread)).posts.length, {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);
    const pushed = await pushedContextOf(w.projectId, chat.rid, thread);
    expect(pushed.posts[0]?.message).toBe(posted.id);
    expect(pushed.posts[0]?.images?.map((i) => [i.name, i.mime])).toEqual([
      ['loi.png', 'image/png'],
      ['huge.png', 'image/png'],
    ]);
    const line = roomAsksLine([
      {
        id: 'a2',
        rid: chat.rid,
        thread,
        question: 'ảnh gì?',
        sinceMs: MIN,
        heard: { author: 'alice', messageId: posted.id, edit: false, pushed },
      },
    ]);
    expect(line).toContain('loi.png');
    expect(line).toContain('image/png');
    expect(line).toContain(String(pushed.posts[0]?.images?.[0]?.ref));
    expect(line).toContain(`threads/${thread}/images?rid=${chat.rid}&message=${posted.id}&n=<n>`);

    const door = (q: string) =>
      api(
        w.owner,
        'GET',
        `/api/projects/${w.projectId}/support/master-posts/threads/${thread}/images?${q}`,
      );
    const ok = await door(`rid=${chat.rid}&message=${posted.id}&n=1`);
    expect(ok.status).toBe(200);
    expect(Buffer.from(String(ok.body.dataBase64), 'base64').equals(PNG)).toBe(true);
    expect(ok.body).toMatchObject({ mime: 'image/png', name: 'loi.png', count: 2 });
    const big = await door(`rid=${chat.rid}&message=${posted.id}&n=2`);
    expect(JSON.stringify(big.body)).toContain('SUPPORT_IMAGE_TOO_LARGE');
    const past = await door(`rid=${chat.rid}&message=${posted.id}&n=3`);
    expect(JSON.stringify(past.body)).toContain('SUPPORT_IMAGE_UNKNOWN');
    const second = await chat.say(chat.alice, 'một chủ đề khác');
    const wrong = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/master-posts/threads/${second}/images?rid=${chat.rid}&message=${posted.id}&n=1`,
    );
    expect(JSON.stringify(wrong.body)).toContain('SUPPORT_MESSAGE_UNKNOWN');
  });
});

describe('the reads behind the context an owed read hands (ISS-2304)', () => {
  it('reads the room tree of a thread once for all the placed messages it hands, not once a message', async () => {
    const thread = 'tTree';
    for (let i = 0; i < 5; i++) await seed({ thread, text: `tree ${i}`, at: ago((40 - i) * MIN) });
    const [c] = await rows<{ id: string }>(
      sql`INSERT INTO conversations (adapter, external_id, shape) VALUES ('rocketchat', 'tree-room-tTree', 'group') RETURNING id`,
    );
    const seeded = await rows<{ id: string }>(
      sql`UPDATE support_actions SET conversation_id = ${c?.id}::uuid
           WHERE room_id = ${roomId}::uuid AND thread = ${thread} AND kind = 'message_in' RETURNING id`,
    );
    for (const m of seeded) await placeMessage(m.id, [w.projectId]);
    // the room speaks for the project, and holds one ask of its own and one of another room it may not read
    await db.execute(sql`
      INSERT INTO conversation_participants (conversation_id, kind, user_id, project_id)
      VALUES (${c?.id}::uuid, 'handle', ${w.ownerId}::uuid, ${w.projectId}::uuid)`);
    const [other] = await rows<{ id: string }>(
      sql`INSERT INTO conversations (adapter, external_id, shape) VALUES ('rocketchat', 'tree-room-other', 'group') RETURNING id`,
    );
    await db.execute(sql`
      INSERT INTO conversation_asks (conversation_id, project_id, person_key, subject, subject_key, statement, state, visibility)
      VALUES (${c?.id}::uuid, ${w.projectId}::uuid, 'rc:lan', 'Order date', 'order-date', 'When does the order ship?', 'sent', 'group'),
             (${other?.id}::uuid, ${w.projectId}::uuid, 'rc:minh', 'Refund', 'refund', 'Is the refund done?', 'sent', 'group')`);
    const client = (db as unknown as { $client: { unsafe: (...a: unknown[]) => unknown } }).$client;
    const unsafe = client.unsafe;
    const sent: string[] = [];
    const measuring = new AsyncLocalStorage<true>();
    client.unsafe = (...args: unknown[]) => {
      if (measuring.getStore()) sent.push(String(args[0]));
      return unsafe(...args);
    };
    let pushed: Awaited<ReturnType<typeof pushedContextOf>> | undefined;
    try {
      pushed = await measuring.run(true, () =>
        withReadMemo(() => pushedContextOf(w.projectId, chat.rid, thread)),
      );
    } finally {
      client.unsafe = unsafe;
    }
    expect(pushed?.tree?.messages).toHaveLength(5);
    const count = (re: RegExp) => sent.filter((t) => re.test(t)).length;
    const reads = {
      room: count(/from "conversations" where "conversations"."id" (=|in)/),
      asks: count(/from "conversation_asks"/),
      decisions: sent.filter((t) => /from "conversation_decisions"/.test(t) && !/&& ARRAY/.test(t))
        .length,
    };
    expect(reads, `${sent.length} statements for 5 placed messages`).toEqual({
      room: 1,
      asks: 1,
      decisions: 1,
    });
    // a person's ask in another room is not this room's to read (`tree-read.ts:visibleIn`)
    expect(pushed?.tree?.openAsks.map((a) => a.asked)).toEqual(['When does the order ship?']);
  });

  it('reads the room and its binding once for every thread one owed read hands context for (ISS-2304)', async () => {
    const threads = ['tShared0', 'tShared1', 'tShared2', 'tShared3'];
    for (const [t, thread] of threads.entries())
      for (let i = 0; i < 3; i++)
        await seed({ thread, text: `shared ${t}.${i}`, at: ago((50 - t * 5 - i) * MIN) });
    const client = (db as unknown as { $client: { unsafe: (...a: unknown[]) => unknown } }).$client;
    const unsafe = client.unsafe;
    const sent: string[] = [];
    const measuring = new AsyncLocalStorage<true>();
    client.unsafe = (...args: unknown[]) => {
      if (measuring.getStore()) sent.push(String(args[0]));
      return unsafe(...args);
    };
    try {
      await measuring.run(true, () =>
        withReadMemo(() =>
          Promise.all(threads.map((t) => pushedContextOf(w.projectId, chat.rid, t))),
        ),
      );
    } finally {
      client.unsafe = unsafe;
    }
    const count = (re: RegExp) => sent.filter((t) => re.test(t)).length;
    const rooms = count(/from "support_rooms" where "support_rooms"."rid" =/);
    const bindings = count(/from "integration_bindings" inner join "integration_connections"/);
    expect({ rooms, bindings }, `${sent.length} statements for ${threads.length} threads`).toEqual({
      rooms: 1,
      bindings: 1,
    });
    expect(sent.length).toBeLessThanOrEqual(5 + 4 * threads.length);
  });
});
