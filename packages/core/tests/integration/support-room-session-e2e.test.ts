// @direct-test-of packages/core/src/support/room-session-config.ts
// @direct-test-of packages/core/src/support/room-session-watch.ts
// @direct-test-of packages/core/src/support/screen.ts
// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/support/agent-projects.ts
// @direct-test-of packages/core/src/support/room-delegation.ts
// @direct-test-of packages/core/src/support/master-post-room-session.ts
// @direct-test-of packages/core/src/support/master-post-refusals.ts
// @direct-test-of packages/core/src/support/master-ask-act.ts
// @direct-test-of packages/core/src/support/room-ask-owed.ts
// @direct-test-of packages/core/src/masters/owed-room-asks.ts
// @direct-test-of packages/core/src/integrations/binding-target-types.ts
// @direct-test-of packages/core/src/integrations/rocketchat/schemas.ts
// @direct-test-of packages/core/src/integrations/rocketchat/types.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { ROOM_SESSION_DEFAULTS } from '@forge/contracts/support';
import { roomAsksOwed } from '../../src/support/room-ask-owed.js';
import { delegationRefusal } from '../../src/support/room-delegation.js';
import {
  ASKS_BEFORE_HUNG,
  keepRoomSession,
  oldestUnanswered,
  unansweredMessages,
} from '../../src/support/room-session-watch.js';
import { openSessionTurn } from '../../src/support/session-turns.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// ISS-1678 (REQ-121): a room its binding gives a `roomSession` is voiced by one long-running session.
// The binding names the projects the room serves and is refused by name where it does not; the kernel
// holds only the secret scrub in the room's replies; a master never posts in it; and Forge restarts a
// session that is down or leaves a message unanswered, telling the owner after three failed restarts.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let roomId = '';
let slug = '';
let waiting = '';
let refusedThread = '';
// a box path opens nothing for anyone in a room: the old guards refuse it wherever it goes
const PATH_WORDS = 'It is in /home/dev/checkout/src/app.ts on the box.';

beforeAll(async () => {
  await w.start();
  await w.bind();
  [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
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

describe('the binding names the room session and the projects it serves', () => {
  it('refuses a roomSession naming no project, or one outside the organization, by name', async () => {
    const empty = await w.retarget({ roomSession: { projects: [] } });
    expect(empty.status, JSON.stringify(empty.body)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(empty.body)).toContain('name the projects this room serves');
    const unknown = await w.retarget({ roomSession: { projects: ['no-such-project'] } });
    expect(refusalCodes(unknown.body)).toContain('ROOM_SESSION_PROJECT_UNKNOWN');
  });
});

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

describe('a room session keeps only the secret scrub in the kernel', () => {
  it('posts the reply the old guards refused, and still refuses a secret naming its rule', async () => {
    const put = await w.retarget({ roomSession: { projects: [slug], unansweredMinutes: 1 } });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    await w.settleWarm();
    replyWith(PATH_WORDS);
    const asked = await w.chat.say(w.chat.alice, 'And where is the file now?');
    await w.untilLines((ls) => ls.some((l) => l.tmid === asked && l.text === PATH_WORDS));
    // a secret never leaves: the room's scrub takes the value out before the line is posted
    replyWith('The key is api key: abc123');
    const secretAsk = await w.chat.say(w.chat.bob, 'What is the key?');
    const lines = await w.untilLines((ls) => ls.some((l) => l.tmid === secretAsk));
    const said = lines.filter((l) => l.tmid === secretAsk).map((l) => l.text);
    expect(said.join(' ')).not.toContain('abc123');
  }, 90_000);
});

describe('a master never posts in a room its session voices', () => {
  it('refuses a report by name and posts nothing', async () => {
    const before = (await w.chat.botLines()).length;
    const res = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, {
      text: 'Release 0.1.0 is live.',
      report: 'release 0.1.0',
      rid: w.chat.rid,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(refusalCodes(res.body)).toEqual(['SUPPORT_MASTER_POST_ROOM_SESSION']);
    expect((await w.chat.botLines()).length).toBe(before);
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
    let now = Date.now() + 2 * 60_000;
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
        now += 2 * 60_000;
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
      .poll(() => oldestUnanswered(roomId, 1, new Date(Date.now() + 60_000)), { timeout: 10_000 })
      .toBeNull();
    expect(await keepRoomSession(roomId, new Date(Date.now() + 60_000))).toBe('healthy');
  }, 60_000);
});

describe('a room session asks a project master directly, with no case behind a read', () => {
  it('records the question, owes it to the master until its facts reach the thread, and opens no case', async () => {
    await w.settleWarm();
    const answers: Record<string, unknown>[] = [];
    let armed = true;
    w.box.turnEnd = 'completed';
    w.box.failWith = null;
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from === 'forge' || !armed) continue;
        armed = false;
        answers.push(
          await act({
            action: 'master_ask',
            project: slug,
            thread: m.thread,
            question: 'Which version is live?',
          }),
          await act({
            action: 'master_ask',
            project: 'not-served-slug',
            thread: m.thread,
            question: 'Which version is live?',
          }),
        );
      }
    };
    const asked = await w.chat.say(w.chat.alice, 'Which version is live?');
    await expect.poll(() => answers.length, { timeout: 30_000 }).toBe(2);
    expect(JSON.stringify(answers[0])).toContain('asked');
    expect(refusalCodes(answers[1])).toContain('SUPPORT_MASTER_ASK_NOT_SERVED');
    const owed = await roomAsksOwed(w.projectId);
    expect(owed.map((o) => [o.thread, o.question])).toEqual([[asked, 'Which version is live?']]);
    const [{ n } = { n: -1 }] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM cases WHERE project_id = ${w.projectId}::uuid`,
    );
    expect(n).toBe(0);
    // the master answers by handing the thread the fact: the question is then no longer owed
    w.box.model = async () => {};
    const told = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-tells`, {
      thread: asked,
      rid: w.chat.rid,
      facts: 'Version 1.2.3 is live.',
    });
    expect(told.status, JSON.stringify(told.body)).toBeLessThan(300);
    expect(await roomAsksOwed(w.projectId)).toEqual([]);
  }, 90_000);
});

describe('a session waiting on a master it asked is no fault', () => {
  it('holds the restart for the ask window, then reads the wait as unanswered again', async () => {
    await w.settleWarm();
    let armed = true;
    w.box.turnEnd = 'completed';
    w.box.failWith = null;
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from === 'forge' || !armed) continue;
        armed = false;
        await act({
          action: 'master_ask',
          project: slug,
          thread: m.thread,
          question: 'Is it live?',
        });
      }
    };
    const thread = await w.chat.say(w.chat.alice, 'Is it live?');
    await expect.poll(() => armed, { timeout: 30_000 }).toBe(false);
    await expect
      .poll(async () => (await roomAsksOwed(w.projectId)).some((o) => o.thread === thread), {
        timeout: 10_000,
      })
      .toBe(true);
    const at = (min: number) => new Date(Date.now() + min * 60_000);
    // 20 minutes on: past the room's 10, inside the master's 60, so nothing is unanswered
    expect((await unansweredMessages(roomId, 10, at(20))).map((u) => u.thread)).not.toContain(
      thread,
    );
    // 70 minutes on: the master has not answered, so the wait is a fault again
    expect((await unansweredMessages(roomId, 10, at(70))).map((u) => u.thread)).toContain(thread);
    // the master's facts end the wait
    w.box.model = async () => {};
    const told = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-tells`, {
      thread,
      rid: w.chat.rid,
      facts: 'Yes, it is live.',
    });
    expect(told.status, JSON.stringify(told.body)).toBeLessThan(300);
    expect(await roomAsksOwed(w.projectId)).toEqual([]);
  }, 90_000);
});

describe('a binding that names no roomSession keeps its session all the same', () => {
  it('restarts a running session that took a member message and posted nothing, on the default minutes', async () => {
    // the SidCRM room of ISS-1678's reopening: running, messages injected and settled, nothing posted
    const put = await w.retarget({ roomSession: undefined });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    await w.settleWarm();
    w.box.model = async () => {};
    w.box.turnEnd = 'completed';
    const before = (await toolsOf('room_session_restart')).length;
    const first = await sessionOfRoom();
    await w.chat.say(w.chat.alice, 'Did you take the task?');
    await new Promise((r) => setTimeout(r, 2_000));
    // inside the default wait nothing is a fault; past it the session is restarted
    const at = (min: number) => new Date(Date.now() + min * 60_000);
    expect(await keepRoomSession(roomId, at(ROOM_SESSION_DEFAULTS.unansweredMinutes - 5))).toBe(
      'healthy',
    );
    // past it the live session is asked to answer or mark the message, and a session that takes no
    // turn from that ask is the one restarted (ISS-1717)
    w.box.finishTurns = false;
    try {
      expect(await keepRoomSession(roomId, at(ROOM_SESSION_DEFAULTS.unansweredMinutes + 5))).toBe(
        'asked',
      );
      expect(
        await keepRoomSession(roomId, at(2 * ROOM_SESSION_DEFAULTS.unansweredMinutes + 8)),
      ).toBe('restarted');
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
  const wait = ROOM_SESSION_DEFAULTS.unansweredMinutes;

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
    await w.retarget({ roomSession: undefined });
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
    for (let n = 1; n <= ROOM_SESSION_DEFAULTS.restartsBeforeOwnerTold; n += 1) {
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

// ISS-1783 (REQ-128 BC-1): a standing delegation is saved through the binding door, only on a team-only
// room, and read from the binding at every act, so dropping it revokes it at the next act. Last in the
// file: it leaves the room a team room.
describe('a standing delegation on the binding', () => {
  const delegation = { acts: ['dispatch'], note: 'owner said ship fixes to dev' };
  const actRefusal = async (act: 'dispatch' | 'land') => {
    const [r] = await rows<{ binding_id: string }>(
      sql`SELECT binding_id FROM support_rooms WHERE id = ${roomId}::uuid`,
    );
    const out = await delegationRefusal(
      { bindingId: String(r?.binding_id), projectId: w.projectId },
      act,
    );
    return out && !out.ok ? out.refusals[0] : null;
  };

  it('is refused at write on a room the product users read, by name', async () => {
    const saved = await w.retarget({ roomSession: { projects: [slug], delegation } });
    expect(refusalCodes(saved.body)).toContain('SUPPORT_DELEGATION_ROOM_HAS_OUTSIDERS');
  });

  it('is saved on a team room, makes the named act, refuses another naming who grants it, and ends with the delegation', async () => {
    const saved = await w.retarget({
      support: { readers: 'team', product: 'Catalog, the shop back office' },
      roomSession: { projects: [slug], delegation },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBeLessThan(300);
    expect(await actRefusal('dispatch')).toBeNull();
    const other = await actRefusal('land');
    expect(other?.code).toBe('SUPPORT_DELEGATION_NOT_GRANTED');
    expect(other?.detail).toContain('grants it in');
    const dropped = await w.retarget({ roomSession: { projects: [slug] } });
    expect(dropped.status, JSON.stringify(dropped.body)).toBeLessThan(300);
    expect((await actRefusal('dispatch'))?.code).toBe('SUPPORT_DELEGATION_NOT_GRANTED');
  });
});
