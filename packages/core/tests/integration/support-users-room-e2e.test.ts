import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token is sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api, userToken } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { reportedFor } from '../helpers/master-report.js';
import { AgentWorld, agentBlock } from '../helpers/support-agent-world.js';
import { type Act, code } from '../helpers/support-channel.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/support/read.ts
// @direct-test-of packages/core/src/support/screen.ts
// @direct-test-of packages/core/src/support/interim-post.ts
// @direct-test-of packages/core/src/integrations/rocketchat/support-binding.ts
//
// ISS-872, ISS-1467: a users' group takes no master post in any thread, and a room agent's post holding an
// issue key, MR or PR number, variable name, sha or credential word is refused by name (order codes stay).

const w = new AgentWorld();
let chat: StandInRocketChat;
let owner = '';

const post = async (body: unknown) =>
  api(
    owner,
    'POST',
    `/api/projects/${w.projectId}/support/master-posts`,
    await reportedFor(w.projectId, body),
  );
const codeOf = (res: { body: unknown }) =>
  (res.body as { error?: { refusals?: { code: string }[] } }).error?.refusals?.[0]?.code;
const topLines = (rid: string) => chat.linesIn(rid).filter((l) => !l.tmid);
const allLines = () => chat.linesIn(chat.rid).length;

// the four posts of the trial, in their shape
const FOUR = [
  'Cần quyết định: ISS-89 nên merge hay mở lại?',
  'Cần quyết định: ISS-103 sửa nginx ConfigMap thế nào?',
  'Cần quyết định: ISS-32 đặt VIRTUAL_MACHINES_*_KEY ở đâu?',
  'Cần quyết định: MR !5050 làm lộ credential, có xoay key không?',
];

beforeAll(async () => {
  await w.openAgent({ sharedRoom: true });
  chat = w.stand;
  owner = await userToken(w.ownerId);
  const users = await w.retarget({
    support: { ...agentBlock([w.devTarget]), readers: 'users' },
  });
  if (users.status >= 300) throw new Error(`binding users: ${JSON.stringify(users.body)}`);
  await w.settleWarm();
}, 120_000);

afterAll(() => w.stop());

describe("ISS-872, ISS-1467: a master's post reaches a users' room in no thread", () => {
  it('refuses the four top-level posts of the trial in the users room, posting nothing', async () => {
    const before = allLines();
    for (const text of FOUR) {
      const res = await post({ text, rid: chat.rid });
      expect([res.status, codeOf(res)], JSON.stringify(res.body)).toEqual([
        409,
        'SUPPORT_MASTER_POST_USERS_ROOM',
      ]);
    }
    expect(topLines(chat.rid)).toEqual([]);
    expect(allLines()).toBe(before);
  });

  it("refuses an asker's thread of the users room by name, a plain text and a code alike", async () => {
    const asked = (await w.hear(() => chat.say(chat.bob, 'Nhờ gửi lại đơn PO001453760102901'))).id;
    for (const text of [
      'Đã xong ISS-89, commit 3971924c4.',
      'Đã gửi lại đơn PO001453760102901, số 1453760102901.',
    ]) {
      const res = await post({ text, thread: asked });
      expect([res.status, codeOf(res)], JSON.stringify(res.body)).toEqual([
        409,
        'SUPPORT_MASTER_POST_USERS_ROOM',
      ]);
    }
    expect(w.threadLines(chat.rid, asked)).toEqual([]);
  });

  // ISS-969 c1 and c4 (FB-498): the rooms read names each room's threads, whose they are and when
  // they moved, so a master takes the thread from it to hand its bot facts (master-tells)
  it("names the users room's threads, and refuses a post in a thread told a result, a follow-up too", async () => {
    const asked = (await w.hear(() => chat.say(chat.bob, 'Đơn PO001453760102902 bị lỗi'))).id;
    const read = await api(owner, 'GET', `/api/projects/${w.projectId}/support/rooms`);
    const room = (
      read.body.rooms as {
        id: string;
        rid: string;
        threads: number;
        recentThreads: {
          thread: string;
          asker: string | null;
          lastAt: string;
          feedback: string[];
        }[];
      }[]
    ).find((r) => r.rid === chat.rid);
    expect(room?.recentThreads[0], JSON.stringify(room)).toMatchObject({
      thread: asked,
      asker: expect.any(String),
      feedback: [],
    });
    expect(room?.threads).toBeGreaterThanOrEqual(room?.recentThreads.length ?? 0);
    const roomId = String(room?.id);
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, output)
      VALUES (${roomId}, ${w.projectId}, ${asked}, 'result_told', 'core',
              '{"phase": "resolved", "feedbackKey": "FB-1"}'::jsonb)`);
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, external_id, input)
      VALUES (${roomId}, ${w.projectId}, ${asked}, 'reply', 'session', 'told-msg-1', '{"text": "Đã sửa."}'::jsonb)`);
    const again = 'Bản 0.9.0 đã lên: đơn PO001453760102902 đã gửi được.';
    for (const extra of [{}, { followsUp: 'some-other-msg' }, { followsUp: 'told-msg-1' }]) {
      const res = await post({ text: again, thread: asked, ...extra });
      expect([res.status, codeOf(res)], JSON.stringify(res.body)).toEqual([
        409,
        'SUPPORT_MASTER_POST_USERS_ROOM',
      ]);
    }
    expect(w.threadLines(chat.rid, asked)).toEqual([]);
  });
});

describe("ISS-872: a post into a users' room holding an internal code is refused by name", () => {
  const CASES: [string, string, string][] = [
    ['issue key', 'Lỗi này đã có ở ISS-89.', 'ISS-89'],
    [
      'environment variable name',
      'Thiếu VIRTUAL_MACHINES_*_KEY trên máy.',
      'VIRTUAL_MACHINES_*_KEY',
    ],
    ['commit sha', 'Bản sửa là 3971924c4.', '3971924c4'],
    ['credential word', 'Cần đổi token của nhà cung cấp.', 'token'],
    ['credential word', 'Đang làm key rotation.', 'key rotation'],
  ];

  it('refuses each code kind in a reply, naming the kind and the shape that passes', async () => {
    const outs: Record<string, unknown>[] = [];
    let plain: Record<string, unknown> = {};
    const before = allLines();
    const asked = await w.hear(
      () => chat.say(chat.bob, 'Đơn 1453760102901 của tôi bị lỗi?'),
      async (_t, act: Act, message) => {
        for (const [, text] of CASES) {
          outs.push(await act({ action: 'reply', thread: message().thread, text }));
        }
        expect(allLines()).toBe(before);
        plain = await act({
          action: 'reply',
          thread: message().thread,
          text: 'Đơn 1453760102901 (PO001453760102901) đã được gửi lại.',
        });
      },
    );
    CASES.forEach(([kind, , quote], i) => {
      expect(code(outs[i]), JSON.stringify(outs[i])).toBe('SUPPORT_INTERNAL_CODE');
      expect(JSON.stringify(outs[i])).toContain(`${kind} \\"${quote}\\"`);
      expect(JSON.stringify(outs[i])).toContain('Say it in plain words');
    });
    expect(plain.isError, JSON.stringify(plain)).toBe(false);
    expect(w.threadLines(chat.rid, asked.id).map((l) => l.text)).toEqual([
      'Đơn 1453760102901 (PO001453760102901) đã được gửi lại.',
    ]);
  });

  it('refuses an announcement holding a code, and its refusal spends no hour', async () => {
    let coded: Record<string, unknown> = {};
    let plain: Record<string, unknown> = {};
    await w.hear(
      () => chat.say(chat.bob, 'Hệ thống có bảo trì không?'),
      async (_t, act: Act) => {
        coded = await act({
          action: 'announce',
          rid: chat.rid,
          text: 'Bảo trì cho ISS-103 lúc 22:00.',
        });
        plain = await act({
          action: 'announce',
          rid: chat.rid,
          text: 'Hệ thống bảo trì lúc 22:00.',
        });
      },
    );
    expect(code(coded), JSON.stringify(coded)).toBe('SUPPORT_INTERNAL_CODE');
    expect(plain.isError, JSON.stringify(plain)).toBe(false);
    expect(topLines(chat.rid).map((l) => l.text)).toEqual(['Hệ thống bảo trì lúc 22:00.']);
  });
});

// ISS-1565 (owner 2026-12-04): a person in a users' room hears one reply, the outcome; an interim
// post is refused by name, a fact only they hold is asked once, and nothing else changes.
describe("ISS-1565: an interim post in a users' room is refused, the outcome and an ask post", () => {
  const INTERIM = [
    'Chưa xong, mình sẽ báo lại ạ.', // i18n-allow: the Vietnamese interim post being policed
    'The order is not checked yet, waiting on the supplier team.',
    'It is still in progress, I will report back.',
  ];

  it('refuses each interim post by name with the way on, then posts the fact asked once and the outcome', async () => {
    const outs: Record<string, unknown>[] = [];
    let ask: Record<string, unknown> = {};
    let outcome: Record<string, unknown> = {};
    const before = allLines();
    const asked = await w.hear(
      () => chat.say(chat.bob, 'Đơn của tôi đâu rồi?'),
      async (_t, act: Act, message) => {
        for (const text of INTERIM) {
          outs.push(await act({ action: 'reply', thread: message().thread, text }));
        }
        expect(allLines()).toBe(before);
        ask = await act({
          action: 'reply',
          thread: message().thread,
          text: 'Anh cho em xin mã đơn được không ạ?', // i18n-allow: the fact only the person holds, asked once
        });
        outcome = await act({
          action: 'reply',
          thread: message().thread,
          text: 'Đơn đã được gửi lại, anh bấm Sync lại giúp em ạ.', // i18n-allow: the one outcome
        });
      },
    );
    for (const out of outs) {
      expect(code(out), JSON.stringify(out)).toBe('SUPPORT_INTERIM_POST');
      expect(JSON.stringify(out)).toContain('support.react');
      expect(JSON.stringify(out)).toContain('support.case_say');
    }
    expect(ask.isError, JSON.stringify(ask)).toBe(false);
    const posted = w.threadLines(chat.rid, asked.id).map((l) => l.text);
    expect(posted).toContain('Anh cho em xin mã đơn được không ạ?'); // i18n-allow: the fact only the person holds, asked once
    expect(posted).not.toContain(INTERIM[0]);
    const refused = await rows<{ output: { code: string } }>(
      sql`SELECT output FROM support_actions WHERE kind = 'refused' AND thread = ${asked.id} AND output->>'code' = 'SUPPORT_INTERIM_POST'`,
    );
    expect(refused).toHaveLength(INTERIM.length);
    // the outcome after an ask is held by the one-result rule or posts: it is never an interim refusal
    expect(code(outcome)).not.toBe('SUPPORT_INTERIM_POST');
  });
});
