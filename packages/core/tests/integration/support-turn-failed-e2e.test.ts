// @direct-test-of packages/core/src/support/last-resort.ts
// @direct-test-of packages/core/src/support/turn-retry.ts
// @direct-test-of packages/core/src/support/dispatch.ts
// @direct-test-of packages/core/src/support/delivery.ts
// @direct-test-of packages/core/src/support/inject.ts
// @direct-test-of packages/core/src/agent-sessions/chat-turn.ts
// @direct-test-of packages/core/src/agent-sessions/events-routes.ts
// @direct-test-of packages/core/src/support/room-unanswered.ts
// @direct-test-of packages/core/src/support/alarm-raised.ts

import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token and the product API's credential are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import {
  dispatchChatTurn,
  provideTerminalSessionBridge,
  sessionRowById,
} from '../../src/agent-sessions/index.js';
import { db } from '../../src/db/client.js';
import { supportActions } from '../../src/db/schema-support.js';
import { endRoomLastResortWait } from '../../src/support/last-resort.js';
import type { SessionRow } from '../../src/support/room-session.js';
import { alarmUnanswered } from '../../src/support/room-unanswered.js';
import { roomById } from '../../src/support/store.js';
import { onSupportTurnEnded } from '../../src/support/turn-end.js';
import { RETRY_DELAYS_MS, tellUnanswered } from '../../src/support/turn-retry.js';
import { rows } from '../helpers/factories.js';
import { isRetiredCoreLine } from '../helpers/retired-core-lines.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld, type Turn } from '../helpers/support-world.js';

// REQ-75 r2, BC-11 and BC-18, as ISS-977 revised them: a support session's turn that fails on
// Forge's side is tried again by Forge with a short back-off, each try on the room's history, and
// only once the tries ran out is the project's technical channel told, once, in one notice (ISS-1531:
// the room's people are told nothing, and nobody where the project set no channel up); the message
// stays queued. A room answered since is told again on a later failure. One session runs one turn at a time, and a transcript batch numbered from a stale base
// is told core's next seq. The world is support-room-e2e's: the real Rocket.Chat connection
// manager against a chat server and a box playing the session's Claude Code.

const w = new SupportWorld();
let roomId = '';
let sessionId = '';

beforeAll(async () => {
  await w.start();
  await w.bind();
  await w.bindSharedRoom();
  await w.sharedRoomIs(false);
  const [room] = await w.rooms();
  roomId = String(room?.id);
  sessionId = String(room?.sessionId);
}, 120_000);

afterAll(() => w.stop());

describe('ISS-875: a member past the per-minute cap', () => {
  it('is told nothing by core, the cap is read by the receiver, and the message stays owed (ISS-2112)', async () => {
    await w.untilWarm();
    const limited = {
      product: 'Catalog, the shop back office',
      grants: { abilities: ['read_checkout', 'file_items'] },
    };
    const held = await w.regrant({ ...limited, limits: { messagesPerUserPerMinute: 1 } });
    expect(held.status, JSON.stringify(held.body)).toBe(200);
    await w.settleWarm();
    const seen: string[] = [];
    w.box.model = async (turn) => {
      for (const m of turn.messages) seen.push(m.text);
    };
    const first = await w.chat.say(w.chat.alice, 'Is the shop open?');
    await expect.poll(() => seen, { timeout: 15_000 }).toContain('Is the shop open?');
    await w.chat.say(w.chat.alice, 'One more thing', first);
    await expect.poll(() => seen, { timeout: 30_000 }).toContain('One more thing');
    const other = await w.chat.say(w.chat.alice, 'A new question');
    await expect.poll(() => seen, { timeout: 30_000 }).toContain('A new question');
    const lines = await w.chat.botLines();
    expect(lines.filter((l) => l.text.includes('khá nhiều tin nhắn'))).toHaveLength(0); // i18n-allow: the cap line core no longer posts (ISS-2112)
    expect(other).not.toBe(first);
    // the room's own limits again, for what follows
    expect((await w.regrant(limited)).status).toBe(200);
    await w.settleWarm();
  });
});

const failedLine = (l: { text: string }) =>
  isRetiredCoreLine(l.text) || l.text === 'Assistant reports';

/** The lines of `thread` that are core's failed-turn lines: none since ISS-1531, the technical channel is told instead. */
const failedLines = async (thread: string) =>
  (await w.chat.botLines()).filter((l) => l.tmid === thread && failedLine(l));

const setUpChannel = async () => {
  await w.sharedRoomIs(true);
};

const notices = async () =>
  rows<{ lines: string[] }>(sql`
    SELECT input -> 'ownerNotice' -> 'lines' AS lines FROM support_actions
     WHERE kind = 'message_in' AND input -> 'ownerNotice' ->> 'kind' = 'room-notice'
       AND input -> 'ownerNotice' -> 'lines' ->> 0 = ${`room: ${w.chat.rid}`}`);
const noticeCount = async () => (await notices()).length;

/** Core's error notices in the user's room (the agent's replies and the rate-limit line are not): none. */
const roomLinesAll = () =>
  (w.chat as StandInRocketChat)
    .linesIn(w.chat.rid)
    .filter(
      (l) =>
        failedLine(l) ||
        isRetiredCoreLine(l.text) ||
        l.text.startsWith('The assistant has a problem'),
    );

/** The room's core records of `tool` in `thread`. */
const recorded = async (tool: string, thread: string) =>
  (await w.actions(roomId)).filter(
    (a) => a.kind === 'refused' && a.tool === tool && a.thread === thread,
  ) as { output: Record<string, unknown> }[];

/** A technical notice core handed the operations room's session. */
const isNotice = (m: Turn['messages'][number]) =>
  m.from === 'forge' && m.text.startsWith('Owner notice for');

/** The turns the session was handed `text` in. */
const handed = (seen: Turn[], text: string) =>
  seen.filter((t) => t.messages.some((m) => m.text === text)).length;

/**
 * The session's model for this block: a turn holding a message `failing` still owes a failure ends
 * failed, as a crash or a refused transcript does; any other turn answers every member message.
 */
function play(seen: Turn[], failing: Map<string, number>) {
  w.box.finishTurns = true;
  w.box.model = async (turn, act) => {
    seen.push(turn);
    const owed = turn.messages.find((m) => (failing.get(m.text) ?? 0) > 0);
    if (owed) {
      failing.set(owed.text, (failing.get(owed.text) ?? 0) - 1);
      w.box.turnEnd = 'failed';
      return;
    }
    w.box.turnEnd = 'completed';
    for (const m of turn.messages) {
      if (m.from === 'forge') continue;
      await act({ action: 'reply', thread: m.thread, text: `Answered: ${m.text}` });
    }
  };
}

describe("ISS-977: a turn that fails on Forge's side", () => {
  it('is tried again after a short back-off and answered, with no line posted and the try on the history', async () => {
    await w.untilWarm();
    const seen: Turn[] = [];
    play(seen, new Map([['Where is my parcel?', 1]]));
    const parcel = await w.chat.say(w.chat.alice, 'Where is my parcel?');
    await w.untilLines((ls) =>
      ls.some((l) => l.tmid === parcel && l.text === 'Answered: Where is my parcel?'),
    );
    expect(handed(seen, 'Where is my parcel?')).toBe(2);
    expect(await failedLines(parcel)).toEqual([]);
    const tries = await recorded('turn_retry', parcel);
    expect(tries).toHaveLength(1);
    expect(tries[0]?.output).toMatchObject({ try: 1, of: 3 });
    expect(String(tries[0]?.output.cause)).toMatch(/ended failed/);
    expect(await recorded('turn_failed', parcel)).toEqual([]);
  }, 60_000);

  // ISS-1531: where the project set no technical channel up the failure is said nowhere, the record
  // says why, and a channel set up later is told on the next failure
  it('says nothing anywhere where the project has no technical channel, and records why', async () => {
    const room = await roomById(roomId);
    // the message answered above, told now as if its tries had run out
    const parcel = (
      await db
        .select()
        .from(supportActions)
        .where(and(eq(supportActions.roomId, roomId), eq(supportActions.kind, 'message_in')))
    ).find((m) => (m.input as { text?: string } | null)?.text === 'Where is my parcel?');
    if (!room || !parcel) throw new Error('no room or message');
    const before = (await w.chat.botLines()).length;
    await tellUnanswered(room, [parcel], 'a planted failure');
    expect(await w.chat.botLines()).toHaveLength(before);
    expect(await notices()).toEqual([]);
    const told = await recorded('turn_failed', parcel.thread);
    expect(told.at(-1)?.output).toMatchObject({
      posted: false,
      noticeSent: false,
      noticeId: null,
      noticeWhy: 'no-channel',
    });
    expect(
      (
        await rows<{ thread: string | null }>(
          sql`SELECT report_thread AS thread FROM support_rooms WHERE id = ${roomId}::uuid`,
        )
      )[0]?.thread,
    ).toBeNull();
    // that wait is over, as a turn that completed ends it
    await endRoomLastResortWait(room);
    await setUpChannel();
  });

  it('tells the technical channel once its tries ran out, never the room, and keeps the message queued', async () => {
    const seen: Turn[] = [];
    play(seen, new Map([['Refund please', 99]]));
    const refund = await w.chat.say(w.chat.bob, 'Refund please');
    await expect.poll(noticeCount, { timeout: 60_000 }).toBe(1);
    expect(handed(seen, 'Refund please')).toBe(3);
    // "Assistant reports" thread (ISS-1531)
    const [handedNotice] = await notices();
    expect(handedNotice?.lines.join('\n')).toMatch(/turn failed after retries|turn failed/);
    expect(roomLinesAll()).toEqual([]);
    expect(await failedLines(refund)).toEqual([]);
    expect((await recorded('turn_retry', refund)).map((a) => a.output.try)).toEqual([1, 2, 3]);
    await expect
      .poll(async () => (await recorded('turn_failed', refund)).length, { timeout: 15_000 })
      .toBe(1);
    const told = await recorded('turn_failed', refund);
    expect(told[0]?.output).toMatchObject({
      posted: false,
      noticeSent: true,
      waitsOnAnswer: true,
      noticeWhy: null,
    });
    // still queued: waiting for a turn, on the slow back-off, its three tries counted
    const [held] = await rows<{ delivered: boolean; tries: number; wait_s: number }>(sql`
      SELECT delivered_at IS NOT NULL AS delivered, (output->>'tries')::int AS tries,
             EXTRACT(EPOCH FROM ((output->>'retryAt')::timestamptz - now()))::int AS wait_s
        FROM support_actions
       WHERE room_id = ${roomId}::uuid AND kind = 'message_in' AND input->>'text' = 'Refund please'`);
    expect(held).toMatchObject({ delivered: false, tries: 3 });
    expect(held?.wait_s).toBeGreaterThan(Number(RETRY_DELAYS_MS[1]) / 1000);
    // the slow back-off holds it: nothing hands it on meanwhile, and nothing more is posted
    await new Promise((r) => setTimeout(r, 3_000));
    expect(handed(seen, 'Refund please')).toBe(3);
    expect(await notices()).toHaveLength(1);
    // the notice is a turn of the operations room's session on this same box, warmed for it first:
    // it ends here, never as the next test's first turn or beside one of its failing turns
    await expect
      .poll(() => seen.some((t) => t.messages.some(isNotice)) && w.box.idle(), {
        timeout: 30_000,
      })
      .toBe(true);
  }, 90_000);

  it('a held message goes with the next turn, and a room answered since is told again when it fails again', async () => {
    const seen: Turn[] = [];
    const [{ id: refund } = { id: '' }] = await rows<{ id: string }>(sql`
      SELECT thread AS id FROM support_actions
       WHERE room_id = ${roomId}::uuid AND kind = 'message_in' AND input->>'text' = 'Refund please'`);
    play(seen, new Map([['Still there?', 99]]));
    // a new message in the thread is ready at once, and takes the held one along
    await w.chat.say(w.chat.bob, 'Any news?', refund);
    await w.untilLines((ls) =>
      ls.some((l) => l.tmid === refund && l.text === 'Answered: Refund please'),
    );
    expect(seen[0]?.messages.map((m) => m.text).sort()).toEqual(['Any news?', 'Refund please']);
    // that turn ends before the next message, so it goes as a turn of its own
    await expect
      .poll(async () => (await w.rooms())[0]?.sessionStatus === 'completed' && w.box.idle(), {
        timeout: 15_000,
      })
      .toBe(true);
    // a turn completed, so the room's wait is over: its next failure is told again, once
    await w.chat.say(w.chat.bob, 'Still there?', refund);
    await expect.poll(noticeCount, { timeout: 60_000, interval: 250 }).toBe(2);
    expect(roomLinesAll()).toEqual([]);
    expect(handed(seen, 'Still there?')).toBe(3);
    expect(await failedLines(refund)).toEqual([]);
    await expect
      .poll(async () => (await recorded('turn_failed', refund)).length, { timeout: 15_000 })
      .toBe(2);
    // a turn that completes ends the slow back-off: the held message goes with it and is answered
    play(seen, new Map());
    await w.chat.say(w.chat.bob, 'Thanks', refund);
    await w.untilLines((ls) =>
      ls.some((l) => l.tmid === refund && l.text === 'Answered: Still there?'),
    );
  }, 120_000);
});

describe('ISS-2288 c173: one technical notice per waiting message, the unanswered alarm the general one', () => {
  const alarmsOf = (message: string) =>
    rows<{ id: string }>(sql`
      SELECT id FROM support_actions
       WHERE kind = 'message_in' AND input -> 'ownerNotice' ->> 'kind' = 'room-unanswered'
         AND input::text LIKE ${`%${message}%`}`);
  async function spentMessage(external: string, text: string) {
    const room = await roomById(roomId);
    if (!room) throw new Error('no room');
    await endRoomLastResortWait(room);
    const [row] = await db
      .insert(supportActions)
      .values({
        roomId,
        projectId: room.projectId,
        thread: external,
        kind: 'message_in',
        actorKind: 'member',
        actorKey: 'U-bob',
        actorLabel: 'bob',
        externalId: external,
        input: { addressed: 'nobody', text },
        output: { tries: 3 },
        deliveredAt: new Date(),
      })
      .returning();
    if (!row) throw new Error('no message');
    return { room, row };
  }
  const told = (thread: string) => recorded('turn_failed', thread).then((r) => r.at(-1)?.output);

  it('planted: a message the alarm raised is told once when its tries run out, by the alarm', async () => {
    const { room, row } = await spentMessage('M-c173-alarmed', 'Alarmed then failed');
    const before = await noticeCount();
    await alarmUnanswered(new Date(Date.now() + 6 * 60_000));
    expect(await alarmsOf('M-c173-alarmed')).toHaveLength(1);
    await tellUnanswered(room, [row], '3 tries ran out; the last: a planted failure');
    expect(await told(row.thread)).toMatchObject({ noticeSent: false, noticeWhy: 'alarmed' });
    expect(await noticeCount()).toBe(before);
    expect(await alarmsOf('M-c173-alarmed')).toHaveLength(1);
  });

  it('a message the alarm never raised is still told by the retry when its tries run out', async () => {
    const { room, row } = await spentMessage('M-c173-unalarmed', 'Failed with no alarm');
    const before = await noticeCount();
    await tellUnanswered(room, [row], '3 tries ran out; the last: a planted failure');
    expect(await alarmsOf('M-c173-unalarmed')).toEqual([]);
    expect(await told(row.thread)).toMatchObject({ noticeSent: true, noticeWhy: null });
    expect(await noticeCount()).toBe(before + 1);
  });
});

describe('ISS-977: one session, one turn', () => {
  it('two turns handed to one session at once start one, and refuse the other before it writes a seed row', async () => {
    await w.settleWarm();
    w.box.model = async () => {};
    w.box.turnEnd = 'completed';
    // the turns that failed above left the room on a new session (ISS-1101): read the one it holds
    sessionId = String((await w.rooms())[0]?.sessionId);
    const session = await sessionRowById(sessionId);
    if (!session) throw new Error('no session');
    const seeds = async () =>
      (
        await rows<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM agent_session_events WHERE agent_session_id = ${sessionId}::uuid AND kind = 'seed'`,
        )
      )[0]?.n ?? 0;
    const before = await seeds();
    const turn = (message: string) =>
      dispatchChatTurn({
        session,
        project: { id: w.projectId, slug: 'p' },
        client: { deviceId: w.box.deviceId, migrated: false },
        message,
        preBuilt: true,
        actor: { type: 'system' },
      });
    const both = await Promise.allSettled([turn('first'), turn('second')]);
    const refused = both.filter((r) => r.status === 'rejected');
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(String((refused[0] as PromiseRejectedResult).reason)).toMatch(/SESSION_RUNNING/);
    expect(await seeds()).toBe(before + 1);
    await w.settleWarm();
  }, 60_000);

  it("a batch numbered into a seed row core wrote is refused naming core's next seq, which then lands", async () => {
    w.box.finishTurns = false;
    const seen: Turn[] = [];
    w.box.model = async (turn) => {
      seen.push(turn);
    };
    await w.chat.say(w.chat.alice, 'Hello again');
    await expect.poll(() => seen.length, { timeout: 15_000 }).toBe(1);
    const [top] = await rows<{ max: number }>(
      sql`SELECT max(seq)::int AS max FROM agent_session_events WHERE agent_session_id = ${sessionId}::uuid`,
    );
    const seed = Number(top?.max);
    // a box that numbered this turn from the base before core's last seed row, as one restarted
    // beside a second turn did
    const post = (seq: number) =>
      fetch(`${w.core.base}/api/agent-sessions/${sessionId}/events`, {
        method: 'POST',
        headers: { authorization: `Bearer ${w.box.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          events: [{ seq, kind: 'stdout', data: { line: { type: 'assistant' } } }],
        }),
      });
    const clash = await post(seed);
    expect(clash.status).toBe(409);
    const body = (await clash.json()) as { code: string; details: Record<string, unknown> };
    expect(body.code).toBe('SEQ_TAKEN_BY_CORE');
    expect(body.details).toMatchObject({ seq: seed, kind: 'seed', nextSeq: seed + 1 });
    const landed = await post(seed + 1);
    expect(landed.status).toBe(200);
    expect(await landed.json()).toMatchObject({ accepted: 1 });
    w.box.finishTurns = true;
    await w.box.finish(sessionId, 'claude-retry');
  }, 60_000);
});

// Debt 88cadd1d (seen in 2 of 20 loaded runs of support-held-turn-bound-e2e): the box ends a turn
// and only then takes a message core wrote into it, so it acks the write `gone`. When that refusal
// is settled before the failed turn's bridge reads the turn, the message was given back with its
// try uncounted, and ran one try behind the others the turn was handed.
describe('ISS-977: a write the box refused after its turn failed', () => {
  it('counts the failed try for the refused message as for every other the turn took, whichever is read first', async () => {
    await w.settleWarm();
    sessionId = String((await w.rooms())[0]?.sessionId);
    const seen: Turn[] = [];
    w.box.finishTurns = false;
    w.box.model = async (turn) => {
      seen.push(turn);
    };
    // a turn takes alice's message and runs on
    await w.chat.say(w.chat.alice, 'Is checkout down?');
    await expect.poll(() => handed(seen, 'Is checkout down?'), { timeout: 15_000 }).toBe(1);
    // the box ends the turn before it takes what core writes next: bob's message is acked gone
    w.box.lose(sessionId);
    await w.chat.say(w.chat.bob, 'my cart page is blank');
    const refused = async () =>
      (
        await rows<{ intent: string }>(sql`
          SELECT intent_id AS intent FROM session_inbox
           WHERE agent_session_id = ${sessionId}::uuid AND kind = 'inject' AND send_outcome = 'gone'`)
      ).map((r) => r.intent);
    await expect.poll(refused, { timeout: 15_000 }).toHaveLength(1);
    // the turn's failure commits while the refusal still reads it running, and its bridge is late:
    // the refusal, reading it ended, settles the write first
    const late: SessionRow[] = [];
    provideTerminalSessionBridge('supportRoom', async (row) => {
      late.push(row);
    });
    play(seen, new Map());
    w.box.turnEnd = 'failed';
    try {
      await w.box.finish(sessionId, 'claude-ended');
      await expect.poll(() => late.length, { timeout: 15_000 }).toBe(1);
      const injected = async () =>
        (
          await rows<{ n: number }>(sql`
            SELECT count(*)::int AS n FROM support_actions
             WHERE room_id = ${roomId}::uuid AND kind = 'message_in' AND output ? 'injectSeq'`)
        )[0]?.n;
      await expect.poll(injected, { timeout: 15_000 }).toBe(0);
    } finally {
      provideTerminalSessionBridge('supportRoom', onSupportTurnEnded);
    }
    w.box.turnEnd = 'completed';
    await onSupportTurnEnded(late[0] as SessionRow);
    // each waits out the same back-off, its one failed try counted
    const tries = await rows<{ text: string; tries: number | null; delivered: boolean }>(sql`
      SELECT input->>'text' AS text, (output->>'tries')::int AS tries,
             delivered_at IS NOT NULL AS delivered
        FROM support_actions
       WHERE room_id = ${roomId}::uuid AND kind = 'message_in'
         AND input->>'text' IN ('Is checkout down?', 'my cart page is blank')
       ORDER BY created_at`);
    expect(tries).toEqual([
      { text: 'Is checkout down?', tries: 1, delivered: false },
      { text: 'my cart page is blank', tries: 1, delivered: false },
    ]);
  }, 90_000);
});
