// @direct-test-of packages/core/src/support/room-session-watch.ts
// @direct-test-of packages/core/src/support/screen.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import {
  ASKS_BEFORE_HUNG,
  KEPT_DEFAULTS,
  keepRoomSession,
  unansweredMessages,
} from '../../src/support/room-session-watch.js';
import { openSessionTurn } from '../../src/support/session-turns.js';
import { rows } from '../helpers/factories.js';
import { SupportWorld } from '../helpers/support-world.js';

// ISS-1678 (REQ-121), kept by ISS-2027: Forge restarts a room's session that is down or leaves a
// message unanswered, telling the owner after three failed restarts. The `roomSession` block that
// once tuned it is retired: the keeper runs on its own defaults for every room that holds a session.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let roomId = '';
let waiting = '';
let refusedThread = '';
// a box path opens nothing for anyone in a room: the old guards refuse it wherever it goes
const PATH_WORDS = 'It is in /home/dev/checkout/src/app.ts on the box.';

beforeAll(async () => {
  await w.start();
  await w.bind();
  const [room] = await w.rooms();
  roomId = String(room?.id);
}, 120_000);

afterAll(() => w.stop());

const sessionOfRoom = async () => String((await w.rooms())[0]?.sessionId);
const toolsOf = async (tool: string) => (await w.actions(roomId)).filter((a) => a.tool === tool);

function replyWith(text: string): void {
  w.box.turnEnd = 'completed';
  w.box.failWith = null;
  w.box.model = async (turn, act) => {
    for (const m of turn.messages) {
      if (m.from === 'forge') continue;
      await act({ action: 'reply', thread: m.thread, text });
    }
  };
}

describe('before the binding gives the room a session, old guards hold', () => {
  it('refuses a reply naming a box path', async () => {
    await w.untilWarm();
    replyWith(PATH_WORDS);
    const asked = await w.chat.say(w.chat.alice, 'Where is the file?');
    refusedThread = asked;
    await new Promise((r) => setTimeout(r, 6_000));
    expect((await w.chat.botLines()).filter((l) => l.tmid === asked)).toEqual([]);
    expect((await w.actions(roomId)).some((a) => a.kind === 'refused' && a.thread === asked)).toBe(
      true,
    );
  });
});

describe('Forge keeps a room session alive', () => {
  it('asks a session that leaves a message unanswered, restarts only one that takes no turn, tells the owner after three failed restarts, once', async () => {
    await w.settleWarm();
    // a session that takes no turn it is handed (ISS-1717 ruling 1: restart only such a session)
    w.box.finishTurns = false;
    w.box.model = async () => {};
    w.box.turnEnd = 'completed';
    waiting = await w.chat.say(w.chat.alice, 'Is anyone there?');
    await new Promise((r) => setTimeout(r, 2_000));
    let now = Date.now() + 12 * 60_000;
    const first = await sessionOfRoom();
    const seen: (string | null)[] = [];
    // the first pass puts every message that stands to the live session, once each (ISS-1792: not
    // only the oldest; the thread the old guards left unanswered stands too); it restarts nothing
    const standing = await unansweredMessages(roomId, 1, new Date(now));
    expect(standing.length).toBeGreaterThan(0);
    seen.push(await keepRoomSession(roomId, new Date(now)));
    expect(await toolsOf('room_session_restart')).toHaveLength(0);
    expect(await toolsOf('room_session_ask')).toHaveLength(standing.length);
    try {
      for (let i = 0; i < 14 && seen.at(-1) !== 'held'; i += 1) {
        now += 12 * 60_000;
        seen.push(await keepRoomSession(roomId, new Date(now)));
      }
    } finally {
      w.box.finishTurns = true;
      await w.box.endRunning();
    }
    // every restart follows an ask the session did not take; the owner is told once, then it is held
    expect(seen.slice(0, 4)).toEqual(['asked', 'restarted', 'asked', 'restarted']);
    expect(seen.filter((k) => k === 'owner-told')).toHaveLength(1);
    expect(seen.at(-1)).toBe('held');
    expect(await toolsOf('room_session_restart')).toHaveLength(3);
    const told = await toolsOf('room_session_owner_told');
    expect(told).toHaveLength(1);
    expect(await sessionOfRoom()).not.toBe(first);
    // nothing was posted in the room for any of it
    expect((await w.chat.botLines()).some((l) => /restart|session/i.test(l.text))).toBe(false);
  }, 120_000);

  it('reads the room healthy once its session answers', async () => {
    replyWith('Yes, here.');
    const asked = await w.chat.say(w.chat.alice, 'Anyone?', waiting);
    await w.untilLines((ls) => ls.some((l) => l.tmid === waiting && l.text === 'Yes, here.'));
    // the thread the old guards left unanswered is answered too: a wait nobody answered is a fault
    await w.chat.say(w.chat.alice, 'Anyone?', refusedThread);
    await w.untilLines((ls) => ls.some((l) => l.tmid === refusedThread && l.text === 'Yes, here.'));
    expect(asked).toBeTruthy();
    // the reply's record lands just after its line: read the wait gone before reading the room
    await expect
      .poll(() => unansweredMessages(roomId, 1, new Date(Date.now() + 60_000)), { timeout: 10_000 })
      .toEqual([]);
    expect(await keepRoomSession(roomId, new Date(Date.now() + 60_000))).toBe('healthy');
  }, 60_000);
});

describe('a room keeps its session through the keeper', () => {
  it('restarts a running session that took a member message and posted nothing, on the default minutes', async () => {
    // the SidCRM room of ISS-1678's reopening: running, messages injected and settled, nothing posted
    await w.settleWarm();
    w.box.model = async () => {};
    w.box.turnEnd = 'completed';
    const before = (await toolsOf('room_session_restart')).length;
    const first = await sessionOfRoom();
    await w.chat.say(w.chat.alice, 'Did you take the task?');
    await new Promise((r) => setTimeout(r, 2_000));
    // inside the default wait nothing is a fault; past it the session is restarted
    const at = (min: number) => new Date(Date.now() + min * 60_000);
    expect(await keepRoomSession(roomId, at(KEPT_DEFAULTS.unansweredMinutes - 5))).toBe('healthy');
    // past it the live session is asked to answer or mark the message, and a session that takes no
    // turn from that ask is the one restarted (ISS-1717)
    w.box.finishTurns = false;
    try {
      expect(await keepRoomSession(roomId, at(KEPT_DEFAULTS.unansweredMinutes + 5))).toBe('asked');
      expect(await keepRoomSession(roomId, at(2 * KEPT_DEFAULTS.unansweredMinutes + 8))).toBe(
        'restarted',
      );
    } finally {
      w.box.finishTurns = true;
      await w.box.endRunning();
    }
    expect(await toolsOf('room_session_restart')).toHaveLength(before + 1);
    expect(await sessionOfRoom()).not.toBe(first);
  }, 90_000);
});

// ISS-1678 (reopened): the keeper restarted a healthy session over a message it had settled with a
// stated silence, cut a live turn, and told the owner of failures that never happened.
describe('the keeper reads what settles a message and what is a live turn', () => {
  const at = (min: number) => new Date(Date.now() + min * 60_000);
  const wait = KEPT_DEFAULTS.unansweredMinutes;

  // earlier tests leave messages of their own unanswered in this room: settle them, so each read here is of its own
  const settleEarlier = () =>
    rows(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input)
      SELECT DISTINCT room_id, project_id, thread, 'silent', 'session', '{"reason":"test"}'::jsonb
        FROM support_actions WHERE room_id = ${roomId}::uuid AND kind = 'message_in' AND actor_kind = 'member'`);

  async function silentlySettled(): Promise<string> {
    w.box.turnEnd = 'completed';
    w.box.failWith = null;
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from === 'forge') continue;
        await act({ action: 'silent', thread: m.thread, reason: 'chatter' });
      }
    };
    const thread = await w.chat.say(w.chat.alice, 'ok thanks, noted');
    await expect
      .poll(
        async () =>
          (await w.actions(roomId)).some((a) => a.kind === 'silent' && a.thread === thread),
        {
          timeout: 30_000,
        },
      )
      .toBe(true);
    return thread;
  }

  it('a message the session settled with a stated silence is no fault, and no restart', async () => {
    await w.settleWarm();
    await settleEarlier();
    const before = (await toolsOf('room_session_restart')).length;
    const first = await sessionOfRoom();
    const thread = await silentlySettled();
    expect(await unansweredMessages(roomId, wait, at(wait + 5))).not.toContainEqual(
      expect.objectContaining({ thread }),
    );
    // an earlier test's restart may still stand: it ends in recovery, never in another restart
    expect(['healthy', 'recovered']).toContain(await keepRoomSession(roomId, at(wait + 5)));
    expect(await keepRoomSession(roomId, at(wait + 5))).toBe('healthy');
    expect(await toolsOf('room_session_restart')).toHaveLength(before);
    expect(await sessionOfRoom()).toBe(first);
  }, 90_000);

  it('a live turn inside the wait is no fault; one open past it still restarts', async () => {
    await w.settleWarm();
    w.box.model = async () => {};
    w.box.turnEnd = 'completed';
    await settleEarlier();
    const before = (await toolsOf('room_session_restart')).length;
    const first = await sessionOfRoom();
    await w.chat.say(w.chat.alice, 'Did you take the task, is it live?');
    await new Promise((r) => setTimeout(r, 2_000));
    const turnId = await openSessionTurn(first);
    // the turn opened a minute before the pass, which is past the message's wait
    await rows(
      sql`UPDATE support_session_turns SET started_at = ${at(wait + 4).toISOString()}::timestamptz WHERE id = ${turnId}::uuid`,
    );
    // healthy, though an earlier test's restart still stands: it ends in recovery, then in nothing
    expect(['healthy', 'recovered']).toContain(await keepRoomSession(roomId, at(wait + 5)));
    expect(await keepRoomSession(roomId, at(wait + 5))).toBe('healthy');
    expect(await toolsOf('room_session_restart')).toHaveLength(before);
    expect(await sessionOfRoom()).toBe(first);
    // the same turn open since before the wait began is the stalled one
    await rows(
      sql`UPDATE support_session_turns SET started_at = ${at(0).toISOString()}::timestamptz WHERE id = ${turnId}::uuid`,
    );
    // a session that takes no turn from the ask is the one restarted
    w.box.finishTurns = false;
    try {
      expect(await keepRoomSession(roomId, at(wait + 5))).toBe('asked');
      // the ask opened a turn of its own on the box, which never ends it: the stalled turn stays the
      // one open, past the wait, and no turn ended since the ask
      await rows(
        sql`DELETE FROM support_session_turns WHERE session_id = ${first}::uuid AND id <> ${turnId}::uuid`,
      );
      await rows(sql`UPDATE support_session_turns SET ended_at = NULL WHERE id = ${turnId}::uuid`);
      expect(await keepRoomSession(roomId, at(2 * wait + 8))).toBe('restarted');
    } finally {
      w.box.finishTurns = true;
      await w.box.endRunning();
    }
  }, 90_000);

  // ISS-1792: turns that complete without settling a message were read `answered`, so the keeper
  // asked once and the message stood for seven hours with no restart, no ask and no notice
  it('asks again after a turn ended without settling the message, then restarts, and asks the replacement', async () => {
    await w.settleWarm();
    w.box.model = async () => {};
    w.box.turnEnd = 'completed';
    w.box.finishTurns = true;
    await settleEarlier();
    const restarts = (await toolsOf('room_session_restart')).length;
    const first = await sessionOfRoom();
    await w.chat.say(w.chat.alice, 'Is the deploy of the import done?');
    await new Promise((r) => setTimeout(r, 2_000));
    const asksOf = async (session: string) =>
      (await toolsOf('room_session_ask')).filter(
        (a) => (a.output as { sessionId?: string } | null)?.sessionId === session,
      ).length;
    const seen: (string | null)[] = [];
    // each ask is taken and its turn ends with nothing said: the message still stands
    for (let n = 1; n <= ASKS_BEFORE_HUNG; n += 1) {
      seen.push(await keepRoomSession(roomId, at(n * (wait + 2) + 3)));
      await expect.poll(() => asksOf(first), { timeout: 10_000 }).toBe(n);
      await new Promise((r) => setTimeout(r, 2_000));
    }
    expect(seen).toEqual(Array(ASKS_BEFORE_HUNG).fill('asked'));
    // the asks ran out: the session is hung, restarted, and the cause names the turns it ended
    expect(await keepRoomSession(roomId, at((ASKS_BEFORE_HUNG + 1) * (wait + 2) + 3))).toBe(
      'restarted',
    );
    const restart = (await toolsOf('room_session_restart')).at(-1);
    expect(JSON.stringify(restart?.output)).toContain('without answering or marking it');
    expect(await toolsOf('room_session_restart')).toHaveLength(restarts + 1);
    // the replacement session is handed the message afresh
    await w.settleWarm();
    const second = await sessionOfRoom();
    expect(second).not.toBe(first);
    expect(await keepRoomSession(roomId, at((ASKS_BEFORE_HUNG + 2) * (wait + 2) + 3))).toBe(
      'asked',
    );
    expect(await asksOf(second)).toBe(1);
  }, 120_000);

  it('restarts that were for a false fault end in recovery, never in a notice to the owner', async () => {
    await w.settleWarm();
    await settleEarlier();
    const roomRow = (await w.rooms())[0];
    for (let n = 1; n <= KEPT_DEFAULTS.restartsBeforeOwnerTold; n += 1) {
      await rows(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, output)
        VALUES (${roomId}::uuid, ${String(roomRow?.projectId)}::uuid, 'check-room-session', 'operation', 'core', 'room_session_restart', ${JSON.stringify({ n })}::jsonb)`);
    }
    const told = (await toolsOf('room_session_owner_told')).length;
    // every message the room holds is settled by now, so the pass reads no fault
    expect(await keepRoomSession(roomId, at(wait + 5))).toBe('recovered');
    expect(await keepRoomSession(roomId, at(wait + 6))).toBe('healthy');
    expect(await toolsOf('room_session_owner_told')).toHaveLength(told);
  }, 90_000);
});
