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
import { rows } from '../helpers/factories.js';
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
  kind?: 'message_in' | 'reply' | 'master_post';
}): Promise<string> {
  const at = o.at ?? ago(60 * MIN);
  const kind = o.kind ?? 'message_in';
  const [r] = await rows<{ id: string }>(
    kind === 'message_in'
      ? sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
            VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${o.thread}, 'message_in', 'member', ${o.key ?? 'u-bob'}, ${o.key ?? 'bob'},
                    ${JSON.stringify({ text: o.text, ...o.input })}::jsonb, ${o.output ? JSON.stringify(o.output) : null}::jsonb,
                    ${`ext-${o.text}`}, ${o.deliveredAt ? sqlTimestamp(o.deliveredAt) : null}, ${sqlTimestamp(at)})
            RETURNING id`
      : kind === 'reply'
        ? sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
              VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${o.thread}, 'reply', 'session', 'reply', ${JSON.stringify({ text: o.text })}::jsonb, ${sqlTimestamp(at)}) RETURNING id`
        : sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
              VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${o.thread}, 'routed', 'session', 'master_post', ${JSON.stringify({ text: o.text, voice: 'master' })}::jsonb, ${sqlTimestamp(at)}) RETURNING id`,
  );
  return String(r?.id);
}
const voicedOf = async (id: string) =>
  (
    await rows<{ v: unknown }>(
      sql`SELECT output->'voiced' AS v FROM support_actions WHERE id = ${id}::uuid`,
    )
  )[0]?.v;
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
  it('owes the person with nothing after it, and no bot, notice, answered, addressed-away or old message', async () => {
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
    await seed({ thread: 'tAnswered', text: 'ANSWERED person asks' });
    await seed({
      thread: 'tAnswered',
      text: 'the master answers',
      kind: 'master_post',
      at: ago(30 * MIN),
    });
    await seed({ thread: 'tTwo', text: 'FIRST of two', at: ago(90 * MIN) });
    await seed({ thread: 'tTwo', text: 'SECOND of two', key: 'u-alice', at: ago(50 * MIN) });
    await seed({ thread: 'tAway', text: 'AWAY to someone else', input: { addressed: 'others' } });
    await seed({
      thread: 'tOld',
      text: 'OLD past the window',
      at: ago(BACKLOG_LOOKBACK_MS + 60 * MIN),
    });

    await carryRoomBacklogToMasters({ id: roomId, bindingId, projectId: w.projectId });
    expect(await owedTexts()).toEqual(['OPEN person asks', 'SECOND of two']);
  });

  it('takes back a first-sweep block that fails the test, keeps a live row and a person open one', async () => {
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
    await seed({ thread: 'rMarkAns', text: 'answer', kind: 'master_post', at: ago(70 * MIN) });

    expect(await retractBacklogBlocks()).toBe(3);
    expect(await voicedOf(botOld)).toBeNull();
    expect(await voicedOf(answeredOld)).toBeNull();
    expect(await voicedOf(markedAnswered)).toBeNull();
    expect(await voicedOf(liveBot)).toEqual(block);
    expect(await voicedOf(markedOpen)).toEqual({ ...block, backlog: true });
    expect(await retractBacklogBlocks()).toBe(0);
  });
});
