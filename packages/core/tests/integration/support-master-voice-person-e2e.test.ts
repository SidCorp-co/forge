import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import {
  BACKLOG_LOOKBACK_MS,
  carryRoomBacklogToMasters,
  retractBacklogBlocks,
} from '../../src/support/master-voice-backlog.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { roomById } from '../../src/support/store.js';
import { roomAuth } from '../../src/support/thread.js';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { placeMessage } from '../helpers/placed-message.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-backlog.ts
// @direct-test-of packages/core/src/support/master-voice-person.ts
//
// ISS-1885 (REQ-128 BC-14, round 3 finding C): the conversion backlog carries a PERSON's open question
// only. A bot's post, a machine notice from a bot's account, an answered thread, a message to someone else
// and an old one are owed to no master; the rows the first sweep marked that fail the same test are
// taken back, and a block a live message got is kept.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let roomId = '';
let bindingId = '';
const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

async function seed(o: {
  thread: string;
  text: string;
  key?: string;
  at?: Date;
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  deliveredAt?: Date | null;
  unplaced?: true;
  kind?: 'message_in' | 'reply' | 'master_post';
  answers?: string[];
}): Promise<string> {
  const at = o.at ?? ago(60 * MIN);
  const kind = o.kind ?? 'message_in';
  const [r] = await rows<{ id: string }>(
    kind === 'message_in'
      ? sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
            VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${o.thread}, 'message_in', 'member', ${o.key ?? 'u-bob'}, ${(o.key ?? 'bob').replace(/^u-/, '')},
                    ${JSON.stringify({ text: o.text, ...o.input })}::jsonb, ${JSON.stringify({ ...(o.unplaced ? {} : { receiver: { state: 'placed', attempt: 1, at: at.toISOString() } }), ...o.output })}::jsonb,
                    ${`ext-${o.text}`}, ${o.deliveredAt ? sqlTimestamp(o.deliveredAt) : null}, ${sqlTimestamp(at)})
            RETURNING id`
      : kind === 'reply'
        ? sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
              VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${o.thread}, 'reply', 'session', 'reply', ${JSON.stringify({ text: o.text })}::jsonb, ${sqlTimestamp(at)}) RETURNING id`
        : sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
              VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${o.thread}, 'routed', 'session', 'master_post', ${JSON.stringify({ text: o.text, voice: 'master', ...(o.answers ? { answers: o.answers } : {}) })}::jsonb, ${sqlTimestamp(at)}) RETURNING id`,
  );
  const id = String(r?.id);
  // the receiver's placement names the project the sweep carries it to (ISS-2207)
  if (kind === 'message_in' && !o.unplaced) await placeMessage(id, [w.projectId]);
  return id;
}
const voicedOf = async (id: string) =>
  (
    await rows<{ v: unknown }>(
      sql`SELECT output->'voiced' AS v FROM support_actions WHERE id = ${id}::uuid`,
    )
  )[0]?.v;
// a retraction keeps the block and says why (ISS-2207): nothing is removed
const retractedOf = async (id: string) =>
  ((await voicedOf(id)) as { retracted?: { reason?: string }; projects?: string[] } | null)
    ?.retracted?.reason !== undefined;
const owedTexts = async () => (await roomMessagesOwed(w.projectId)).map((m) => m.text).sort();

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
  const [r] = await rows<{ id: string; binding_id: string }>(
    sql`SELECT id, binding_id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${w.projectId}::uuid`,
  );
  roomId = String(r?.id);
  bindingId = String(r?.binding_id);
}, 120_000);

afterAll(() => w.stop());

describe('the conversion backlog carries a person open question only', () => {
  it('owes every message placed on the project that nothing answers, whoever it addresses, and no bot, notice, answered or old message', async () => {
    await db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
    await seed({ thread: 'tOpen', text: 'OPEN person asks' });
    await seed({
      thread: 'tBotFlag',
      text: 'BOT flagged post',
      key: 'u-jarvis',
      input: { bot: true },
    });
    // an account flagged in the room: its later post, unflagged, is the same account's (a machine notice)
    await seed({ thread: 'tNotice', text: 'NOTICE machine has room again', key: 'u-jarvis' });
    const askedAnswered = await seed({ thread: 'tAnswered', text: 'ANSWERED person asks' });
    await seed({
      thread: 'tAnswered',
      text: 'the master answers',
      kind: 'master_post',
      answers: [askedAnswered],
      at: ago(30 * MIN),
    });
    await seed({ thread: 'tTwo', text: 'FIRST of two', at: ago(90 * MIN) });
    await seed({ thread: 'tTwo', text: 'SECOND of two', key: 'u-alice', at: ago(50 * MIN) });
    await seed({ thread: 'tAway', text: 'AWAY to someone else', input: { addressed: 'others' } });
    await seed({ thread: 'tUnplaced', text: 'UNPLACED nobody placed it', unplaced: true });
    await seed({
      thread: 'tOld',
      text: 'OLD past the window',
      at: ago(BACKLOG_LOOKBACK_MS + 60 * MIN),
    });

    await carryRoomBacklogToMasters({ id: roomId, bindingId, projectId: w.projectId });
    expect((await owedTexts()).sort()).toEqual(
      ['AWAY to someone else', 'FIRST of two', 'OPEN person asks', 'SECOND of two'].sort(),
    );
  });

  it('takes back a block that fails the test, whoever wrote it, and keeps a person open one', async () => {
    await db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
    const block = { projects: [w.projectId] };
    const late = (min: number) => ago(min * MIN - 60_000); // delivered a minute after it was recorded
    const botOld = await seed({
      thread: 'rBot',
      text: 'R bot swept',
      key: 'u-jarvis',
      input: { bot: true },
      output: { voiced: block },
      at: ago(80 * MIN),
      deliveredAt: late(79),
    });
    const answeredOld = await seed({
      thread: 'rAns',
      text: 'R answered swept',
      output: { voiced: block },
      at: ago(80 * MIN),
      deliveredAt: late(79),
    });
    await seed({ thread: 'rAns', text: 'answer', kind: 'reply', at: ago(70 * MIN) });
    const liveBot = await seed({
      thread: 'rLive',
      text: 'R live bot',
      key: 'u-jarvis',
      input: { bot: true },
      output: { voiced: block },
      at: ago(80 * MIN),
      deliveredAt: ago(80 * MIN),
    });
    const markedOpen = await seed({
      thread: 'rOpen',
      text: 'R open marked',
      output: { voiced: { ...block, backlog: true } },
      at: ago(80 * MIN),
    });
    const markedAnswered = await seed({
      thread: 'rMarkAns',
      text: 'R marked answered',
      output: { voiced: { ...block, backlog: true } },
      at: ago(80 * MIN),
    });
    await seed({
      thread: 'rMarkAns',
      text: 'answer',
      kind: 'master_post',
      answers: [markedAnswered],
      at: ago(70 * MIN),
    });

    expect(await retractBacklogBlocks()).toBe(4);
    expect(await retractedOf(botOld), 'botOld keeps its block and its reason').toBe(true);
    expect(await retractedOf(answeredOld), 'answeredOld keeps its block and its reason').toBe(true);
    expect(await retractedOf(markedAnswered), 'markedAnswered keeps its block and its reason').toBe(
      true,
    );
    // a live row of the same kind (a bot's) goes with them: no master waits on it
    expect(await retractedOf(liveBot), 'liveBot keeps its block and its reason').toBe(true);
    expect(await voicedOf(markedOpen)).toEqual({ ...block, backlog: true });
    expect(await retractBacklogBlocks()).toBe(0);
  });

  it('reads rows as the live path wrote them: no text rule drops a machine notice, a mention of a bot or an unflagged account answering it; all stay owed as placed', async () => {
    await db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
    const block = { projects: [w.projectId] };
    // live rows: voiced as they were recorded, delivered the moment they were recorded, no basis
    const live = (o: Parameters<typeof seed>[0]) => {
      const at = o.at ?? ago(60 * MIN);
      return seed({ ...o, at, output: { voiced: block }, deliveredAt: at });
    };
    // a person asks a bot by mention, the bot answers twice (no bot flag anywhere)
    await live({
      thread: 'W',
      text: 'ASK @jarvis hộ em',
      key: 'u-anh',
      input: { addressed: 'others' },
      at: ago(120 * MIN),
    });
    await live({ thread: 'W', text: 'JARVIS ack', key: 'u-jarvis', at: ago(110 * MIN) });
    await live({ thread: 'W', text: 'JARVIS final', key: 'u-jarvis', at: ago(100 * MIN) });
    // machine notices from an account that looks like a member
    for (const [i, min] of [90, 80, 70].entries())
      await live({
        thread: 'B',
        text: `✅ Machine "m${i}" has room again; these schedules run again:`,
        key: 'u-amanda',
        at: ago(min * MIN),
      });
    // a member posting twice: the first has a later post, the second stands
    await live({ thread: 'L', text: 'LEVY first', key: 'u-levy', at: ago(60 * MIN) });
    await live({ thread: 'L', text: 'LEVY second', key: 'u-levy', at: ago(50 * MIN) });
    await live({ thread: 'P', text: 'PERSON open', key: 'u-thanh', at: ago(40 * MIN) });

    const want = [
      'ASK @jarvis hộ em',
      'JARVIS ack',
      'JARVIS final',
      'LEVY first',
      'LEVY second',
      'PERSON open',
      ...[0, 1, 2].map((i) => `✅ Machine "m${i}" has room again; these schedules run again:`),
    ].sort();
    // the owed read holds whatever the rows carry
    expect(await owedTexts()).toEqual(want);
    // and the boot sweep takes the failing blocks back, the live ones of the same kind too
    expect(await retractBacklogBlocks()).toBe(0); // nothing fails a record fact: no text rule takes a notice back
    expect(await owedTexts()).toEqual(want);
    expect(await retractBacklogBlocks()).toBe(0);
  });
});

describe('a room that answers only mentions, a team member and an acknowledgement', () => {
  // a voiced binding answers by the voice's own block, not by `support` (`support/grants.ts:voicedRoomConfigOf`, ISS-1885)
  const setAnswers = (mode: 'mentions' | null) =>
    db.execute(
      mode
        ? sql`UPDATE integration_bindings SET config = jsonb_set(config, '{masterVoice}', (config->'masterVoice') || '{"answers":"mentions"}'::jsonb) WHERE id = ${bindingId}::uuid`
        : sql`UPDATE integration_bindings SET config = jsonb_set(config, '{masterVoice}', (config->'masterVoice') - 'answers') WHERE id = ${bindingId}::uuid`,
    );
  const block = () => ({ voiced: { projects: [w.projectId] } });

  it('owes a mention-only room only what mentions the bot: context rows, unstamped rows and the account answering a mention are no wait', async () => {
    await db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
    await setAnswers('mentions');
    try {
      // the data of #sid-catalog: kept as context by the live path, then given a block by the first sweep
      await seed({
        thread: 'M1',
        text: 'tắt n295 schedule @jarvis CTX',
        key: 'u-thanh',
        input: { context: true },
        output: block(),
        at: ago(80 * MIN),
      });
      await seed({
        thread: 'M1',
        text: 'JARVIS replies in the thread',
        key: 'u-jarvis',
        input: { context: true },
        output: block(),
        at: ago(70 * MIN),
      });
      await seed({
        thread: 'M2',
        text: 'standalone post UNSTAMPED',
        key: 'u-jarvis',
        output: block(),
        at: ago(60 * MIN),
      });
      // the live path heard these: stamped for the bot
      await seed({
        thread: 'M3',
        text: '@babo YOU asked',
        key: 'u-thanh',
        input: { addressed: 'you' },
        output: block(),
        at: ago(50 * MIN),
      });
      expect(await owedTexts()).toEqual(['@babo YOU asked']);
      // the boot sweep takes the three failing blocks back, once
      expect(await retractBacklogBlocks()).toBe(3);
      expect(await owedTexts()).toEqual(['@babo YOU asked']);
      expect(await retractBacklogBlocks()).toBe(0);
    } finally {
      await setAnswers(null);
    }
    await db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
    await seed({
      thread: 'M4',
      text: 'CTX in an every-message room',
      input: { context: true },
      output: block(),
    });
    await seed({ thread: 'M5', text: 'PLAIN in an every-message room', output: block() });
    expect(await owedTexts()).toEqual(['PLAIN in an every-message room']);
  });

  it('reads no addressing from an unstamped row’s text: an @name of an account of the room, that account answering, and a stranger’s are all owed as placed', async () => {
    await db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
    await seed({
      thread: 'U1',
      text: '@levy kiểm giúp UNSTAMPED',
      key: 'u-thanh',
      output: block(),
      at: ago(90 * MIN),
    });
    await seed({
      thread: 'U1',
      text: '@thanh Dạ xong REPLY',
      key: 'u-levy',
      output: block(),
      at: ago(80 * MIN),
    });
    await seed({
      thread: 'U2',
      text: '@nobodyknown hello STRANGER',
      key: 'u-thanh',
      output: block(),
      at: ago(70 * MIN),
    });
    expect((await owedTexts()).sort()).toEqual(
      ['@levy kiểm giúp UNSTAMPED', '@thanh Dạ xong REPLY', '@nobodyknown hello STRANGER'].sort(),
    );
  });

  it('owes a team member’s message as placed, and an “oki” is owed too: no text rule reads it as an acknowledgement', async () => {
    await db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
    const room = await roomById(roomId);
    const { namespace } = await roomAuth(room as never);
    await db.execute(
      sql`INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
          VALUES ('rocketchat', ${namespace}, 'u-roto', ${w.ownerId}::uuid, 'chat_code')`,
    );
    try {
      await seed({
        thread: 'C1',
        text: 'REPORT lỗi đã sửa xong',
        key: 'u-roto',
        output: block(),
        at: ago(90 * MIN),
      });
      const real = await seed({
        thread: 'C2',
        text: 'a real question from a person',
        key: 'u-nhi',
        at: ago(120 * MIN),
        output: block(),
      });
      await seed({
        thread: 'C2',
        text: 'the answer',
        kind: 'master_post',
        answers: [real],
        at: ago(110 * MIN),
      });
      await seed({
        thread: 'C2',
        text: 'oki nhé',
        key: 'u-nhi',
        output: block(),
        at: ago(100 * MIN),
      });
      await seed({
        thread: 'C3',
        text: 'oki nhé later',
        key: 'u-nhi',
        output: block(),
        at: ago(60 * MIN),
      });
      await seed({
        thread: 'C4',
        text: 'ok nhưng cho em hỏi thêm',
        key: 'u-nhi',
        at: ago(60 * MIN),
        output: block(),
      });
      await seed({ thread: 'C4', text: 'x', kind: 'reply', at: ago(70 * MIN) });
      expect((await owedTexts()).sort()).toEqual(
        ['REPORT lỗi đã sửa xong', 'ok nhưng cho em hỏi thêm', 'oki nhé', 'oki nhé later'].sort(),
      );
    } finally {
      await db.execute(sql`DELETE FROM assistant_speaker_links WHERE external_id = 'u-roto'`);
    }
  });
});

describe('ISS-1885 s8: the old session decisions and the 24-hour window', () => {
  const sessionRow = (thread: string, kind: string, at: Date, text = 'decided') =>
    db.execute(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, created_at)
          VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, ${kind}, 'session', ${JSON.stringify({ reason: text })}::jsonb, ${sqlTimestamp(at)})`,
    );

  it('a message the old session decided on (silent, diagnose, filed as feedback) is handled; one it did not decide on stays owed', async () => {
    await db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
    await seed({ thread: 'dSilent', text: 'D silent image', at: ago(120 * MIN) });
    await sessionRow('dSilent', 'silent', ago(119 * MIN));
    await seed({ thread: 'dDiag', text: 'D diagnosed', at: ago(120 * MIN) });
    await sessionRow('dDiag', 'diagnose', ago(119 * MIN));
    await seed({ thread: 'dFb', text: 'D merged into feedback', at: ago(120 * MIN) });
    await sessionRow('dFb', 'feedback_recorded', ago(119 * MIN));
    await seed({ thread: 'dEarlier', text: 'D decided BEFORE it', at: ago(100 * MIN) });
    await sessionRow('dEarlier', 'silent', ago(150 * MIN));
    await seed({ thread: 'dOpen', text: 'D open, nothing decided', at: ago(120 * MIN) });
    await carryRoomBacklogToMasters({ id: roomId, bindingId, projectId: w.projectId });
    expect(await owedTexts()).toEqual(['D decided BEFORE it', 'D open, nothing decided']);
  });

  it('carries nothing older than 24 hours (2.5 days old is dropped) and takes an older backlog block back', async () => {
    await db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
    const day = 24 * 60 * MIN;
    await seed({ thread: 'wFresh', text: 'W fresh', at: ago(5 * 60 * MIN) });
    await seed({ thread: 'wOld', text: 'W two and a half days old', at: ago(2.5 * day) });
    await carryRoomBacklogToMasters({ id: roomId, bindingId, projectId: w.projectId });
    expect(await owedTexts()).toEqual(['W fresh']);
    // an earlier sweep's block (the old 3-day window) on a 2.5-day-old row is taken back; a live block of that age is not touched
    const stale = await seed({
      thread: 'wStale',
      text: 'W stale block',
      at: ago(2.5 * day),
      output: { voiced: { projects: [w.projectId], basis: 'only', backlog: true } },
    });
    const live = await seed({
      thread: 'wLive',
      text: 'W live block',
      at: ago(2.5 * day),
      output: { voiced: { projects: [w.projectId], basis: 'only' } },
    });
    await retractBacklogBlocks();
    expect(await retractedOf(stale)).toBe(true);
    expect(await voicedOf(live)).toBeTruthy();
  });
});

describe('ISS-1885 s8: a colleague of another project and a bot-shaped report are owed as placed', () => {
  it('owes an account linked to a member of another project of the org what the receiver placed on this project, and a bold dated opening too', async () => {
    await db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
    const [home] = await rows<{ org_id: string }>(
      sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
    );
    const other = await createTestProject(w.ownerId, { orgId: String(home?.org_id) });
    const colleague = await createTestUser();
    await addProjectMember(other.id, colleague.id, 'member'); // a member of another project only
    const room = await roomById(roomId);
    const { namespace } = await roomAuth(room as never);
    await db.execute(
      sql`INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
          VALUES ('rocketchat', ${namespace}, 'u-roto2', ${colleague.id}::uuid, 'chat_code')`,
    );
    try {
      await seed({ thread: 'X1', text: 'X colleague report to the customer', key: 'u-roto2' });
      await seed({
        thread: 'X2',
        text: '**CDP hằng ngày – 15/12/2026** - 114 đơn',
        key: 'u-levy',
      });
      await seed({ thread: 'X3', text: '**Kiểm tra mail 17/12: không có lỗi**', key: 'u-levy' });
      await seed({ thread: 'X5', text: 'X a customer asks about an order', key: 'u-tram' });
      await seed({
        thread: 'X6',
        text: 'X a person writing 3/4 of the order is late',
        key: 'u-tram',
      });
      await carryRoomBacklogToMasters({ id: roomId, bindingId, projectId: w.projectId });
      expect((await owedTexts()).sort()).toEqual(
        [
          '**CDP hằng ngày – 15/12/2026** - 114 đơn',
          '**Kiểm tra mail 17/12: không có lỗi**',
          'X colleague report to the customer',
          'X a customer asks about an order',
          'X a person writing 3/4 of the order is late',
        ].sort(),
      );
    } finally {
      await db.execute(sql`DELETE FROM assistant_speaker_links WHERE external_id = 'u-roto2'`);
    }
  });
});
