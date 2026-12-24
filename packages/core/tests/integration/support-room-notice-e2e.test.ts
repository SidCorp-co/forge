// @direct-test-of packages/core/src/support/last-resort.ts
// @direct-test-of packages/core/src/support/technical-channel.ts
// @direct-test-of packages/core/src/support/turn-retry.ts
// @direct-test-of packages/core/src/support/inbound.ts

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token and the product API's credential are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { sql } from 'drizzle-orm';
import { endRoomLastResortWait } from '../../src/support/last-resort.js';
import { roomById } from '../../src/support/store.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// ISS-1531 (owner ruling 2026-12-03): core's error notices (the room's broken
// line, a failed turn's line, the offline line, the Assistant-reports thread) are never posted in a
// user's room. They go only to the project's technical channel where one is configured, and nowhere
// where none is. The world is support-turn-failed-e2e's.

const w = new SupportWorld();
let roomId = '';

beforeAll(async () => {
  await w.start();
  await w.bind();
  await w.bindSharedRoom();
  await w.sharedRoomIs(false);
  const [room] = await w.rooms();
  roomId = String(room?.id);
}, 120_000);

afterAll(() => w.stop());

const stand = () => w.chat as StandInRocketChat;

/** Every line the bot posted in the user's room, its threads and its top level alike. */
const userRoomLines = () => stand().linesIn(w.chat.rid);

/** The turn a message in `thread` is handed to ends failed, every time, as a crashed box does. */
function failEveryTurn() {
  w.box.finishTurns = true;
  w.box.model = async () => {
    w.box.turnEnd = 'failed';
  };
}

/** The room's `turn_failed` records, once core has decided what to say about a failure. */
const failureRecords = () =>
  rows<{ output: { posted: boolean; noticeSent: boolean; noticeWhy: string | null } }>(sql`
    SELECT output FROM support_actions
     WHERE room_id = ${roomId}::uuid AND kind = 'refused' AND tool = 'turn_failed'`);

/**
 * Core's notice of a failed room is facts handed to the technical channel's agent (ISS-2228), one
 * `message_in` per wait whose `ownerNotice.kind` is 'room-notice'; core posts no line of it anywhere.
 */
const handedNotices = async () =>
  rows<{ lines: string[] }>(sql`
    SELECT input -> 'ownerNotice' -> 'lines' AS lines FROM support_actions
     WHERE kind = 'message_in' AND input -> 'ownerNotice' ->> 'kind' = 'room-notice'
       AND input -> 'ownerNotice' -> 'lines' ->> 0 = ${`room: ${w.chat.rid}`}`);

describe('ISS-1531: a failing room turn', () => {
  it('posts nothing in the user room, and nothing anywhere where the project has no technical channel', async () => {
    await w.untilWarm();
    failEveryTurn();
    const thread = await w.chat.say(w.chat.bob, 'Refund please');
    await expect.poll(async () => (await failureRecords()).length, { timeout: 60_000 }).toBe(1);
    // [ROOM_NOTICE_IN_USER_ROOM] before the fix: the broken-room line stood in an "Assistant reports" thread
    expect(userRoomLines(), 'a notice reached the user room').toEqual([]);
    expect(stand().linesIn(`D-${w.chat.alice.username}`)).toEqual([]);
    expect((await failureRecords())[0]?.output).toMatchObject({
      posted: false,
      noticeSent: false,
      noticeWhy: 'no-channel',
    });
    const [report] = await rows<{ thread: string | null }>(
      sql`SELECT report_thread AS thread FROM support_rooms WHERE id = ${roomId}::uuid`,
    );
    expect(report?.thread, 'no report thread was opened').toBeNull();
    expect(thread).toBeTruthy();
  }, 90_000);

  it("hands one notice's facts to the project's technical channel agent where one is configured, and posts nothing in the user room", async () => {
    const room = await roomById(roomId);
    if (!room) throw new Error('no room');
    // the earlier failure's wait is over, as a turn that completed ends it
    await endRoomLastResortWait(room);
    await w.sharedRoomIs(true);
    const thread = await w.chat.say(w.chat.bob, 'Where is my invoice?');
    await expect.poll(async () => (await handedNotices()).length, { timeout: 60_000 }).toBe(1);
    const [notice] = await handedNotices();
    expect(notice?.lines.join('\n')).toMatch(/failed/i);
    // a second failure of the same wait hands nothing more
    await w.chat.say(w.chat.bob, 'Anyone?', thread);
    await new Promise((r) => setTimeout(r, 2_000));
    expect(await handedNotices()).toHaveLength(1);
    // core posts no line of it: the technical channel's DM stands empty
    expect(stand().linesIn(`D-${w.chat.alice.username}`)).toEqual([]);
    expect(userRoomLines(), 'a notice reached the user room').toEqual([]);
  }, 120_000);
});
