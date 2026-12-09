// @direct-test-of packages/core/src/support/room-session-config.ts
// @direct-test-of packages/core/src/support/room-session-watch.ts
// @direct-test-of packages/core/src/support/screen.ts
// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/support/agent-projects.ts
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
import {
  keepRoomSession,
  oldestUnanswered,
  unansweredMessages,
} from '../../src/support/room-session-watch.js';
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
  it('restarts a session that leaves a message unanswered, tells the owner after three failed restarts, once', async () => {
    await w.settleWarm();
    w.box.model = async () => {};
    w.box.turnEnd = 'completed';
    waiting = await w.chat.say(w.chat.alice, 'Is anyone there?');
    await new Promise((r) => setTimeout(r, 2_000));
    let now = Date.now() + 2 * 60_000;
    const first = await sessionOfRoom();
    const seen: (string | null)[] = [];
    for (let i = 0; i < 5; i += 1) {
      seen.push(await keepRoomSession(roomId, new Date(now)));
      now += 2 * 60_000;
    }
    expect(seen).toEqual(['restarted', 'restarted', 'restarted', 'owner-told', 'held']);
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
    expect(await keepRoomSession(roomId, at(ROOM_SESSION_DEFAULTS.unansweredMinutes + 5))).toBe(
      'restarted',
    );
    expect(await toolsOf('room_session_restart')).toHaveLength(before + 1);
    expect(await sessionOfRoom()).not.toBe(first);
  }, 90_000);
});
