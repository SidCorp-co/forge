// @direct-test-of packages/core/src/support/account-limit.ts
// @direct-test-of packages/core/src/support/turn-retry.ts
// @direct-test-of packages/core/src/support/dispatch.ts
// @direct-test-of packages/core/src/conversations/last-resort.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { tellAccountLimit } from '../../src/support/account-limit.js';
import type { SessionRow } from '../../src/support/room-session.js';
import { roomById } from '../../src/support/store.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld, type Turn } from '../helpers/support-world.js';

// ISS-1687 (owner ruling 2026-12-08): a provider's usage limit on the box's account is one event.
// Three rooms whose turns fail on the same limit produce exactly one post, in the shared operations
// room's top level, and one more when a turn completes again; no project thread is told anything.
// A room failure of any other cause is told in its project's technical thread, as before.

const w = new SupportWorld();
const LIMIT_TEXT = "You've hit your 5-hour limit · resets 11am (Asia/Bangkok)";

const stand = () => w.chat as StandInRocketChat;
/** What the bot said in a thread of the shared room: a project's technical thread. */
const threadLines = () => w.sharedLines();
/**
 * Core writes no sentence of a limit (ISS-2228): it hands the technical channel's agent the facts as
 * an owner-notice firing, one `message_in` per start and one per lift, and posts nothing itself.
 */
const handed = async (marker: string) =>
  (
    await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM support_actions
       WHERE kind = 'message_in' AND input -> 'ownerNotice' ->> 'kind' = 'account-limit'
         AND input -> 'ownerNotice' -> 'lines' ->> 0 LIKE ${`%${marker}%`}`)
  )[0]?.n ?? 0;
const startedHanded = () => handed('limit was reached');
const liftedHanded = () => handed('limit lifted');

let roomId = '';

beforeAll(async () => {
  await w.start();
  await w.bind();
  await w.bindSharedRoom();
  const [room] = await w.rooms();
  roomId = String(room?.id);
}, 180_000);

afterAll(() => w.stop());

function play(seen: Turn[], end: 'completed' | 'failed', failWith: string | null) {
  w.box.finishTurns = true;
  w.box.turnEnd = end;
  w.box.failWith = failWith;
  w.box.model = async (turn, act) => {
    seen.push(turn);
    if (end === 'failed') return;
    for (const m of turn.messages) {
      if (m.from === 'forge') continue;
      await act({ action: 'reply', thread: m.thread, text: `Answered: ${m.text}` });
    }
  };
}

describe('ISS-1687: a provider usage limit on the account', () => {
  it('hands the facts once in the shared channel for a room whose turn fails on it, and its project thread is told nothing', async () => {
    await w.untilWarm();
    const seen: Turn[] = [];
    play(seen, 'failed', LIMIT_TEXT);
    await stand().say(stand().alice, 'Is the shop open?');
    await expect.poll(() => startedHanded(), { timeout: 60_000 }).toBe(1);
    expect(
      (
        await rows<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM support_actions
           WHERE kind = 'message_in' AND input -> 'ownerNotice' ->> 'kind' = 'account-limit'
             AND input -> 'ownerNotice' -> 'lines' ->> 1 LIKE 'reset time the provider printed: %'`)
      )[0]?.n,
    ).toBe(1);
    // the room's tries run out (5 s and 20 s back-offs): its record names why no thread was told
    await expect
      .poll(
        async () =>
          (await w.actions(roomId)).filter(
            (a) =>
              a.tool === 'turn_failed' &&
              (a.output as { noticeWhy?: unknown }).noticeWhy === 'account-limit',
          ).length,
        { timeout: 90_000 },
      )
      .toBe(1);
    expect(await startedHanded()).toBe(1);
    expect(threadLines()).toEqual([]);
  }, 180_000);

  it('hands the facts once for three rooms failing on the same limit', async () => {
    const room = await roomById(roomId);
    if (!room) throw new Error('no room');
    // a turn that ended on the limit, on the box the first failure above was told for
    const failed = {
      deviceId: w.box.deviceId,
      status: 'failed',
      failureReason: 'provider_usage_limit',
      metadata: null,
    } as SessionRow;
    // the limit is told already (above) for this box: three more rooms failing on it post nothing
    const told = await Promise.all(
      [1, 2, 3].map(() => tellAccountLimit({ ...room, id: randomUUID() }, failed)),
    );
    expect(told.map((t) => (t.posted ? 'posted' : t.why))).toEqual([
      'already-told',
      'already-told',
      'already-told',
    ]);
    expect(await startedHanded()).toBe(1);
  });

  it('hands the facts once more when a turn completes again, and a second completed turn posts nothing', async () => {
    const seen: Turn[] = [];
    play(seen, 'completed', null);
    await stand().say(stand().alice, 'Back yet?');
    await expect
      .poll(() => liftedHanded(), { timeout: 60_000 })
      .toBe(1);
    await stand().say(stand().alice, 'And now?');
    await expect.poll(() => seen.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    await new Promise((r) => setTimeout(r, 2_000));
    expect(await liftedHanded()).toBe(1);
    expect(await startedHanded()).toBe(1);
    expect(threadLines()).toEqual([]);
  }, 120_000);

  it('still hands a failure of any other cause as a room notice, never as the account limit', async () => {
    const seen: Turn[] = [];
    play(seen, 'failed', 'API Error: 500 the provider broke');
    await stand().say(stand().alice, 'Refund please');
    // ISS-2228: core writes no sentence of it either; the facts of the failed room are handed to the technical channel's agent
    const roomNotices = async () =>
      (
        await rows<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM support_actions
           WHERE kind = 'message_in' AND input -> 'ownerNotice' ->> 'kind' = 'room-notice'
             AND input -> 'ownerNotice' -> 'lines' ->> 2 LIKE '%assistant''s turn failed%'`)
      )[0]?.n ?? 0;
    await expect.poll(roomNotices, { timeout: 90_000 }).toBeGreaterThan(0);
    expect(await startedHanded()).toBe(1);
  }, 120_000);
});
