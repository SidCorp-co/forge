import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { casesOwedPorts } from '../../src/execution-ports-cases.js';
import { roomAsksLine } from '../../src/masters/owed-room-asks.js';
import { threadPosts } from '../../src/support/master-thread-read.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { roomById } from '../../src/support/store.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { addProjectMember, bindTestRunner, createTestProject, rows } from '../helpers/factories.js';
import { placeMessage } from '../helpers/placed-message.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-settle.ts
// @direct-test-of packages/core/src/support/master-voice-person.ts
// @direct-test-of packages/core/src/support/master-thread-read.ts
// @direct-test-of packages/core/src/support/technical-channel.ts
// @direct-test-of packages/core/src/masters/owed-room-asks.ts
// ISS-2288 c103, FB-1458 and ISS-2193 c1, c4, c5: what is owed follows the room's answers mode and the receiver's placement,
// and every owed message is shown to its master.

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let epod = '';
let mail = '';
let epodRoom = '';
const THREAD_EPOD = 'EPODthread0000001';
const THREAD_MAIL = 'MAILthread0000001';
const MIN = 60_000;
const now = Date.now();
let seq = 0;

const slugOf = async (id: string) =>
  String(
    (await rows<{ slug: string }>(sql`SELECT slug FROM projects WHERE id = ${id}::uuid`))[0]?.slug,
  );

async function bindOps(projectId: string, rid: string): Promise<string> {
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Babo',
    config: {
      serverUrl: chat.serverUrl,
      role: {
        name: 'babo',
        persona: 'You are Babo. You coordinate Forge and delivery for the team.',
        grants: ['read'],
      },
    },
    secrets: { authToken: chat.bot.authToken, userId: chat.bot.userId },
    bindings: [
      {
        projectId,
        role: 'service',
        target: { provider: 'rocketchat', rids: [rid], operations: { scope: 'forge' } },
      },
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  await settleOutbox();
  const connection = String((rc.body.connection as { id: string }).id);
  const [b] = await rows<{ id: string }>(
    sql`SELECT id FROM integration_bindings WHERE connection_id = ${connection}::uuid`,
  );
  return String(b?.id);
}

async function record(projectId: string, bindingId: string, threads: Record<string, string>) {
  const path = `/api/projects/${projectId}/bindings/${bindingId}`;
  const got = await api(w.owner, 'GET', path);
  expect(got.status, JSON.stringify(got.body)).toBe(200);
  const document = got.body.document as { target: { operations?: Record<string, unknown> } };
  const put = await api(w.owner, 'PUT', path, {
    baseRevision: got.body.revision,
    document: {
      ...document,
      target: {
        ...document.target,
        operations: {
          ...document.target.operations,
          scope: 'forge',
          threads: { [chat.rid3]: threads },
        },
      },
    },
  });
  expect(put.status, JSON.stringify(put.body)).toBe(200);
}

async function message(o: {
  roomId: string;
  projectId: string;
  thread: string;
  text: string;
  voiced: string[];
  min: number;
  placeOn?: string[];
  addressed?: 'you' | 'others' | 'nobody';
}): Promise<string> {
  seq += 1;
  const [row] = await rows<{ id: string }>(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
    VALUES (${o.roomId}::uuid, ${o.projectId}::uuid, ${o.thread}, 'message_in', 'member', 'u-owner', 'owner',
            ${JSON.stringify({ text: o.text, ...(o.addressed ? { addressed: o.addressed } : {}) })}::jsonb,
            ${JSON.stringify({ voiced: { projects: o.voiced, basis: 'placed' }, receiver: { state: 'placed', attempt: 1 } })}::jsonb,
            ${`ext-${seq}`}, ${new Date(now - o.min * MIN).toISOString()}::timestamptz, ${new Date(now - o.min * MIN).toISOString()}::timestamptz)
    RETURNING id`);
  const id = String(row?.id);
  await placeMessage(id, o.placeOn ?? o.voiced, { kind: 'wait', state: 'open' });
  return id;
}

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  epod = w.projectId;
  const [org] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${epod}::uuid`,
  );
  mail = (await createTestProject(w.ownerId, { orgId: String(org?.org_id), name: 'Sidcorp Mail' }))
    .id;
  await addProjectMember(mail, w.ownerId, 'owner');
  await bindTestRunner(mail, w.box.deviceId);
  const binding = await bindOps(epod, chat.rid3);
  const threads = {
    [await slugOf(epod)]: THREAD_EPOD,
    [await slugOf(mail)]: THREAD_MAIL,
  };
  await record(epod, binding, threads);
  [{ id: epodRoom } = { id: '' }] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid3} AND project_id = ${epod}::uuid`,
  );
}, 240_000);

afterAll(() => w.stop());

describe('ISS-2288 c103: in a room its binding answers by mention only, an untagged message is owed to no master', () => {
  it('lists, marks overdue and briefs only the message that mentions the room’s bot (epod e28644f8, #sid-catalog)', async () => {
    const [binding] = await rows<{ id: string; config: unknown }>(
      sql`SELECT b.id, b.config FROM integration_bindings b JOIN support_rooms r ON r.binding_id = b.id WHERE r.id = ${epodRoom}::uuid`,
    );
    const T = 'MENTIONSthread001';
    await db.execute(sql`UPDATE integration_bindings
      SET config = config || jsonb_build_object('masterVoice', jsonb_build_object('projects', '[]'::jsonb, 'rooms', jsonb_build_object(${chat.rid3}::text, '{"answers":"mentions"}'::jsonb)))
      WHERE id = ${String(binding?.id)}::uuid`);
    try {
      const toJarvis = await message({
        roomId: epodRoom,
        projectId: epod,
        thread: T,
        text: '@jarvis kiểm tra doanh thu cửa hàng giúp em',
        voiced: [epod],
        min: 180,
        addressed: 'others',
      });
      const toNobody = await message({
        roomId: epodRoom,
        projectId: epod,
        thread: T,
        text: 'store ops: hôm nay chưa đối soát',
        voiced: [epod],
        min: 170,
        addressed: 'nobody',
      });
      const tagged = await message({
        roomId: epodRoom,
        projectId: epod,
        thread: T,
        text: '@babo bản sửa đã lên chưa?',
        voiced: [epod],
        min: 160,
        addressed: 'you',
      });
      const owed = (await roomMessagesOwed(epod)).filter((m) => m.thread === T).map((m) => m.id);
      // red before: only a row with no `addressed` (a backfilled one) was dropped, so the @jarvis and untagged
      // messages, which the live path records as `others` and `nobody`, were listed OVERDUE on epod's master
      expect(owed, `owed to epod in a mention-only room: ${owed.join(', ')}`).toEqual([tagged]);
      const asks = (await casesOwedPorts.roomAsksOwed?.(epod)) ?? [];
      const line = roomAsksLine(asks);
      expect(asks.map((a) => a.id)).not.toContain(toJarvis);
      expect(asks.map((a) => a.id)).not.toContain(toNobody);
      expect(line).not.toContain(toJarvis);
      expect(line).not.toContain(toNobody);
      expect(line).toContain(tagged);

      await db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, external_id, created_at)
        VALUES (${epodRoom}::uuid, ${epod}::uuid, ${T}, 'routed', 'session', 'master_post',
                ${JSON.stringify({ text: 'rồi ạ', answers: [tagged] })}::jsonb, 'sent-followup', ${new Date(now - 150 * MIN).toISOString()}::timestamptz)`);
      const followUp = await message({
        roomId: epodRoom,
        projectId: epod,
        thread: T,
        text: 'thế bao giờ có số',
        voiced: [epod],
        min: 140,
        addressed: 'nobody',
      });
      const after = (await roomMessagesOwed(epod)).filter((m) => m.thread === T).map((m) => m.id);
      expect(after, 'the follow-up in an answered thread is left out').toEqual([followUp]);

      const T2 = 'MENTIONSthread002';
      await db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id, created_at)
        VALUES (${epodRoom}::uuid, ${epod}::uuid, ${T2}, 'reply', 'session',
                ${JSON.stringify({ text: 'đã nhận' })}::jsonb, 'sent-agent-reply', ${new Date(now - 130 * MIN).toISOString()}::timestamptz)`);
      const agentFollowUp = await message({
        roomId: epodRoom,
        projectId: epod,
        thread: T2,
        text: 'thế bao giờ xong',
        voiced: [epod],
        min: 120,
        addressed: 'nobody',
      });
      const afterAgent = (await roomMessagesOwed(epod))
        .filter((m) => m.thread === T2)
        .map((m) => m.id);
      expect(afterAgent, 'the follow-up in a thread the room agent answered').toEqual([
        agentFollowUp,
      ]);
    } finally {
      await db.execute(
        sql`UPDATE integration_bindings SET config = ${JSON.stringify(binding?.config)}::jsonb WHERE id = ${String(binding?.id)}::uuid`,
      );
    }
  });
});

const masterPost = (o: { thread: string; by: string; min: number; answers?: string[] }) =>
  db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, external_id, created_at)
    VALUES (${epodRoom}::uuid, ${epod}::uuid, ${o.thread}, 'routed', 'session', 'master_post',
            ${JSON.stringify({ text: 'Đã xong', by: w.ownerId, for: o.by, ...(o.answers ? { answers: o.answers } : {}) })}::jsonb,
            ${`mp-${o.min}-${o.thread}`}, ${new Date(now - o.min * MIN).toISOString()}::timestamptz)`);

describe('ISS-2193 c5: the 12-24 thread, planted: each cause leaves the owner’s message owed to the project it was placed on', () => {
  it('an owner message voiced to another project, his addressed:others reply, and a master post answering another message', async () => {
    const T = 'ISS2193c5thread01';
    const owner = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: T,
      text: 'Anh cần bản đối soát tháng 12',
      voiced: [epod],
      placeOn: [mail],
      min: 60,
    });
    const reply = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: T,
      text: '@thuan gửi giúp anh file',
      voiced: [mail],
      min: 50,
      addressed: 'others',
    });
    const other = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: T,
      text: 'còn việc khác',
      voiced: [mail],
      min: 40,
    });
    await masterPost({ thread: T, by: mail, min: 30, answers: [other] });
    const owed = (await roomMessagesOwed(mail)).filter((m) => m.thread === T).map((m) => m.id);
    // red on each cause: the basis (epod) choosing the owner, an addressed:others drop, a later post settling by time
    expect(owed.sort(), 'owed to mail in the planted thread').toEqual([owner, reply].sort());
    expect((await roomMessagesOwed(epod)).map((m) => m.id)).not.toContain(owner);
  });
});

describe('ISS-2193 c4: the thread door names the project the receiver placed a message on, not a stored answerer', () => {
  it('a row whose answerer still names epod, placed on mail, reads claimed by mail', async () => {
    const T = 'ISS2193c4thread01';
    const id = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: T,
      text: 'row of 12-24',
      voiced: [epod],
      placeOn: [mail],
      min: 20,
    });
    await db.execute(
      sql`UPDATE support_actions SET output = output || jsonb_build_object('answerer', jsonb_build_object('by', 'master', 'project', ${epod}::text)) WHERE id = ${id}::uuid`,
    );
    const room = await roomById(epodRoom);
    if (!room) throw new Error('no room');
    const post = (await threadPosts(room, T)).find((p) => p.text === 'row of 12-24');
    expect(post?.claimedBy).toBe(await slugOf(mail));
  });
});

describe('ISS-2283 c143: the thread door shows a post the room agent sent there by the technical route', () => {
  async function raise(from: string, into: string, messageId: string, text: string, min: number) {
    const room = await roomById(epodRoom);
    const at = new Date(now - min * MIN).toISOString();
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, output, external_id, created_at)
      VALUES (${epodRoom}::uuid, ${epod}::uuid, ${from}, 'routed', 'session', 'technical',
              ${JSON.stringify({ thread: from, need: 'finding', text })}::jsonb,
              ${JSON.stringify({ route: 'technical', channel: 'thread', rid: room?.rid, thread: into, messageId })}::jsonb,
              ${messageId}, ${at}::timestamptz)
      RETURNING id`);
  }

  it('a raise from another thread landing in H5YtqRJbscQFayKxD is read there with its chat message id, and not where it was raised', async () => {
    const T = 'H5YtqRJbscQFayKxD';
    await raise('ISS2283c143asker1', T, 'nipFLf9NkFZtMCf2F', 'the proxy key is set by Thanh', 15);
    await raise(T, 'ISS2283c143other1', 'elsewhere00000001', 'a finding posted elsewhere', 14);
    const room = await roomById(epodRoom);
    if (!room) throw new Error('no room');
    const posts = await threadPosts(room, T);
    expect(posts.find((p) => p.message === 'nipFLf9NkFZtMCf2F')).toMatchObject({
      by: 'agent',
      text: 'the proxy key is set by Thanh',
    });
    expect(posts.map((p) => p.message)).not.toContain('elsewhere00000001');
    const origin = await threadPosts(room, 'ISS2283c143asker1');
    expect(origin.map((p) => p.message)).not.toContain('nipFLf9NkFZtMCf2F');
  });
});

describe('ISS-2193 c1: every message owed to a master is shown to it, past the ten its line names', () => {
  it('lists the oldest of twelve at the owed door the line points to', async () => {
    const T = 'ISS2193c1thread01';
    const ids: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      ids.push(
        await message({
          roomId: epodRoom,
          projectId: mail,
          thread: T,
          text: `wait ${i}`,
          voiced: [mail],
          min: 300 - i,
        }),
      );
    }
    const asks = (await casesOwedPorts.roomAsksOwed?.(mail)) ?? [];
    const line = roomAsksLine(asks);
    expect(line, 'the oldest is past the ten the line names').not.toContain(ids[0]);
    expect(line).toContain('/support/master-owed?rid=<room>&thread=<thread>');
    const door = await api(
      w.owner,
      'GET',
      `/api/projects/${mail}/support/master-owed?rid=${chat.rid3}&thread=${T}`,
    );
    expect(door.status, JSON.stringify(door.body)).toBe(200);
    expect((door.body.owed as { id: string }[]).map((o) => o.id)).toEqual(ids);
  });
});
