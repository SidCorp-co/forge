import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import {
  carryRoomBacklogToMasters,
  retractBacklogBlocks,
} from '../../src/support/master-voice-backlog.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { roomById } from '../../src/support/store.js';
import { roomAuth } from '../../src/support/thread.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { untilReceived } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-person.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/master-voice-backlog.ts
//
// ISS-2043 (FB-1227): the owner wrote in a thread its project's master owns (voiced, basis `thread`) and
// no master pass listed it. The owed read judged a live message by the backlog's person test: the owner
// is a member of the project (the team reporting), and the other bot answering beside him in the thread
// (an unflagged account) read as a later post that answered him; the boot's retraction then took the
// voiced block off the rows. The thread is the master's, so the owner's words in it are owed until the
// master answers or states silence. Replays the four real messages of room c4f706ae, thread
// XQHEiGjSv8HTytmpY (2026-12-21 21:38 to 21:43Z), each accounted once.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let roomId = '';
let bindingId = '';
const MIN = 60_000;
const T0 = Date.now() - 40 * MIN; // 21:38:32Z, the first of the four
const at = (sec: number) => new Date(T0 + sec * 1000);
const THREAD = 'XQHEiGjSv8HTytmpY';
let seq = 0; // the chat server's message ids: one each (a text's `@` must not stand in for one)
const OWNER = 'u-chuongld';
const ROTO = 'u-roto';

async function seedMember(o: {
  thread?: string;
  key: string;
  text: string;
  at: Date;
  addressed: 'you' | 'others' | 'nobody';
  voiced?: Record<string, unknown>;
}): Promise<string> {
  const [r] = await rows<{ id: string }>(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${o.thread ?? THREAD}, 'message_in', 'member', ${o.key}, ${o.key.replace(/^u-/, '')},
                ${JSON.stringify({ text: o.text, addressed: o.addressed })}::jsonb,
                ${o.voiced ? JSON.stringify({ voiced: o.voiced }) : null}::jsonb,
                ${`ext-${++seq}`}, ${sqlTimestamp(o.at)}, ${sqlTimestamp(o.at)})
        RETURNING id`,
  );
  return String(r?.id);
}

const masterPost = (at_: Date, thread = THREAD) =>
  db.execute(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'routed', 'session', 'master_post', '{"text":"answered"}'::jsonb, ${sqlTimestamp(at_)})`,
  );
const silent = (at_: Date, thread = THREAD) =>
  db.execute(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'silent', 'session', 'silent', '{}'::jsonb, ${sqlTimestamp(at_)})`,
  );
const clear = () => db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
const owedTexts = async () => (await roomMessagesOwed(w.projectId)).map((m) => m.text);
const voicedCount = async () =>
  (
    await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_actions WHERE room_id = ${roomId}::uuid AND output ? 'voiced'`,
    )
  )[0]?.n;

/** The thread as the record held it at 21:43:48Z: the owner's four, and roto answering beside him. */
async function replay(thread = THREAD) {
  const block = { projects: [w.projectId], basis: 'thread' };
  const first = await seedMember({
    thread,
    key: OWNER,
    text: '@roto follow @babo until the REQ list is done',
    at: at(0),
    addressed: 'you',
    voiced: block,
  });
  await seedMember({
    thread,
    key: ROTO,
    text: '@chuongld I follow this batch here until it is done',
    at: at(26),
    addressed: 'others',
  });
  await seedMember({
    thread,
    key: OWNER,
    text: 'is this the Babo that is working @roto',
    at: at(66),
    addressed: 'others',
    voiced: block,
  });
  await seedMember({
    thread,
    key: ROTO,
    text: '@chuongld yes, this room carries the master voice',
    at: at(89),
    addressed: 'others',
  });
  await seedMember({
    thread,
    key: OWNER,
    text: 'how do you split the work, @babo. Did you read the impact on the codebase',
    at: at(170),
    addressed: 'nobody',
    voiced: block,
  });
  await seedMember({
    thread,
    key: OWNER,
    text: '@babo',
    at: at(205),
    addressed: 'you',
    voiced: block,
  });
  await seedMember({
    thread,
    key: ROTO,
    text: '@chuongld one more thing: the master cannot read the thread by itself',
    at: at(248),
    addressed: 'others',
  });
  await seedMember({
    thread,
    key: OWNER,
    text: '@roto why not let babo follow directly?',
    at: at(316),
    addressed: 'others',
    voiced: block,
  });
  return first;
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
  const [r] = await rows<{ id: string; binding_id: string }>(
    sql`SELECT id, binding_id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${w.projectId}::uuid`,
  );
  roomId = String(r?.id);
  bindingId = String(r?.binding_id);
  // the owner holds a seat on the project: his chat account is linked to it, as the real one is
  const room = await roomById(roomId);
  const { namespace } = await roomAuth(room as never);
  await db.execute(
    sql`INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
        VALUES ('rocketchat', ${namespace}, ${OWNER}, ${w.ownerId}::uuid, 'chat_code')`,
  );
}, 120_000);

afterAll(async () => {
  await db.execute(sql`DELETE FROM assistant_speaker_links WHERE external_id = ${OWNER}`);
  await w.stop();
});

describe('ISS-2043: the owner writes in a thread its master owns', () => {
  it('owes each owner message the receiver placed on the master once, whomever it addresses, and none of the other bot’s', async () => {
    await clear();
    await replay();
    const expected = [
      '@roto follow @babo until the REQ list is done',
      'is this the Babo that is working @roto',
      'how do you split the work, @babo. Did you read the impact on the codebase',
      '@babo',
      '@roto why not let babo follow directly?',
    ];
    expect(await owedTexts()).toEqual(expected);
    // read again: a replay lists the same, never twice
    expect(await owedTexts()).toEqual(expected);
  });

  it('keeps each owed through the boot sweeps: no owner message loses its block; the sweep carries the three of the other bot, once', async () => {
    expect(await voicedCount()).toBe(5);
    // the owner's five keep theirs: a mention of roto drops nothing, the placement decides (ISS-2193)
    expect(await retractBacklogBlocks()).toBe(0);
    // roto's three were never placed: the backlog sweep, which reads no addressing now, carries them (a master may see human-to-human lines)
    const carried = await carryRoomBacklogToMasters({
      id: roomId,
      bindingId,
      projectId: w.projectId,
    });
    expect(carried).toHaveLength(3);
    expect(
      await carryRoomBacklogToMasters({ id: roomId, bindingId, projectId: w.projectId }),
    ).toEqual([]);
    expect(await retractBacklogBlocks()).toBe(0);
    expect(await voicedCount()).toBe(8);
    expect(await owedTexts()).toHaveLength(8);
    const [wake] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pipeline_outbox WHERE type = 'roomAsk.asked' AND payload->>'askId' IN (SELECT id::text FROM support_actions WHERE room_id = ${roomId}::uuid)`,
    );
    expect(wake?.n).toBe(3); // the seeds were written without the live path's wake; the sweep wakes once for each of the three it carried
  });

  it('owes nothing once the master answers in the thread, and a rebuild does not owe it again', async () => {
    await masterPost(at(330));
    expect(await owedTexts()).toEqual([]);
    // the sweeps may take the answered blocks back; nothing is then carried again
    await retractBacklogBlocks();
    expect(
      await carryRoomBacklogToMasters({ id: roomId, bindingId, projectId: w.projectId }),
    ).toEqual([]);
    expect(await owedTexts()).toEqual([]);
  });

  it('keeps a recorded silence: the message it settled is not owed again after a rebuild', async () => {
    await clear();
    await replay('SILENT');
    await silent(at(400), 'SILENT');
    expect(await owedTexts()).toEqual([]);
    await retractBacklogBlocks();
    await carryRoomBacklogToMasters({ id: roomId, bindingId, projectId: w.projectId });
    expect(await owedTexts()).toEqual([]);
  });

  it('owes the master a message only where it is voiced for its project', async () => {
    await clear();
    await seedMember({
      key: OWNER,
      text: 'for the other project',
      at: at(10),
      addressed: 'nobody',
      voiced: { projects: ['00000000-0000-4000-8000-000000000001'], basis: 'thread' },
    });
    await seedMember({
      key: OWNER,
      thread: 'NOTYOURS',
      text: 'kept as context on this record',
      at: at(20),
      addressed: 'nobody',
      voiced: { projects: [], basis: 'thread', notYours: true },
    });
    expect(await owedTexts()).toEqual([]);
  });
});

describe('ISS-2043: the live path raises the wake in the transaction that makes the message owed', () => {
  it('records the block and one roomAsk.asked wake per message, and a redelivered frame adds none', async () => {
    await clear();
    const id = await chat.say(chat.bob, 'a plain request to the master');
    await expect
      .poll(
        async () =>
          (
            await rows<{ n: number }>(
              sql`SELECT count(*)::int AS n FROM support_actions WHERE room_id = ${roomId}::uuid AND kind = 'message_in' AND external_id = ${id} AND output ? 'voiced'`,
            )
          )[0]?.n,
        { timeout: 20_000 },
      )
      .toBe(1);
    const wakeCount = async () =>
      (
        await rows<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM pipeline_outbox o JOIN support_actions a ON a.id::text = o.payload->>'askId' WHERE o.type = 'roomAsk.asked' AND a.external_id = ${id}`,
        )
      )[0]?.n;
    await untilReceived();
    expect(await wakeCount()).toBe(1);
    expect(await owedTexts()).toEqual(['a plain request to the master']);
    expect(await wakeCount()).toBe(1);
  });
});
