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
import { seedProjectDocument } from '../helpers/release-world.js';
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
  rows<{ output: { posted: boolean; roomLine: string | null; roomLineWhy: string | null } }>(sql`
    SELECT output FROM support_actions
     WHERE room_id = ${roomId}::uuid AND kind = 'refused' AND tool = 'turn_failed'`);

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
      roomLine: null,
      roomLineWhy: 'no-channel',
    });
    const [report] = await rows<{ thread: string | null }>(
      sql`SELECT report_thread AS thread FROM support_rooms WHERE id = ${roomId}::uuid`,
    );
    expect(report?.thread, 'no report thread was opened').toBeNull();
    expect(thread).toBeTruthy();
  }, 90_000);

  it("posts one notice in the project's technical channel where one is configured, and nothing in the user room", async () => {
    const room = await roomById(roomId);
    if (!room) throw new Error('no room');
    // the earlier failure's wait is over, as a turn that completed ends it
    await endRoomLastResortWait(room);
    await seedProjectDocument(w.projectId, w.ownerId, {
      environments: {},
      extra: { technicalChannel: { kind: 'dm', user: w.chat.alice.username } },
    });
    const thread = await w.chat.say(w.chat.bob, 'Where is my invoice?');
    const direct = `D-${w.chat.alice.username}`;
    await expect.poll(() => stand().linesIn(direct).length, { timeout: 60_000 }).toBe(1);
    const [notice] = stand().linesIn(direct);
    expect(notice?.text).toContain(w.chat.rid);
    expect(notice?.text).toMatch(/failed/i);
    // a second failure of the same wait says nothing more
    await w.chat.say(w.chat.bob, 'Anyone?', thread);
    await new Promise((r) => setTimeout(r, 2_000));
    expect(stand().linesIn(direct)).toHaveLength(1);
    expect(userRoomLines(), 'a notice reached the user room').toEqual([]);
  }, 120_000);
});
