import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { casesOwedPorts } from '../../src/execution-ports-cases.js';
import { roomAsksLine } from '../../src/masters/owed-room-asks.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { RECEIVER_TRIES, RECEIVER_WAIT_MS, receiveOwed } from '../../src/support/receiver.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { placeEach, type ReceiverTurn, type TreeCall } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/receiver.ts
// @direct-test-of packages/core/src/support/receiver-turn.ts
// @direct-test-of packages/core/src/support/receiver-state.ts
// @direct-test-of packages/core/src/support/receiver-act.ts
// @direct-test-of packages/core/src/support/pushed-tree.ts
// @direct-test-of packages/core/src/support/inbound.ts
// @direct-test-of packages/core/src/masters/owed-room-tree.ts
// @direct-test-of packages/core/src/conversations/room-receiver.ts
// @direct-test-of packages/core/src/conversations/receiver-reads.ts
// @direct-test-of packages/core/src/conversations/tree-shadow.ts
//
// ISS-2089 (REQ-143 BC-1 to BC-5): what a voiced room's master is handed, driven from messages on the
// chat server. The receiver's model is scripted, so this proves the wiring, never a model's judgement.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

type Place = { act: string; [key: string]: unknown };
const place = (turn: ReceiverTurn, tree: TreeCall, acts: Place[]) =>
  tree('place', { message: turn.place[0]?.id, acts });

const pointsIn = (turn: ReceiverTurn): { node: string; statement: string }[] =>
  turn.text
    .split('\n')
    .filter((l) => l.startsWith('{"node":'))
    .map((l) => JSON.parse(l) as { node: string; statement: string });

/** What the master reads of `thread` once `text` is owed, as its wake line carries it. */
async function handed(thread: string, text: string): Promise<string> {
  const owed = async () =>
    ((await casesOwedPorts.roomAsksOwed?.(w.projectId)) ?? []).filter(
      (m) => m.thread === thread && m.question === text,
    );
  await expect.poll(async () => (await owed()).length, { timeout: 15_000 }).toBe(1);
  return roomAsksLine(await owed());
}

async function masterSays(thread: string, text: string): Promise<void> {
  const out = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, {
    rid: chat.rid,
    thread,
    text,
  });
  expect(out.status, JSON.stringify(out.body)).toBeLessThan(300);
}

const ok = (out: Record<string, unknown>) => expect(out.isError, JSON.stringify(out)).toBe(false);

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
}, 120_000);

afterAll(() => w.stop());

beforeEach(() => {
  w.box.receiverModel = placeEach;
});

describe('a message of a bound room goes through the receiver before its master is handed it', () => {
  it('hands on a found answer when the member asks again, so the question is not asked again', async () => {
    w.box.receiverModel = async (turn, tree) => {
      ok(
        await place(turn, tree, [
          { act: 'open', kind: 'question', statement: 'Which day order 4417 ships' },
        ]),
      );
    };
    const thread = await chat.say(chat.bob, 'When does order 4417 ship?');
    await handed(thread, 'When does order 4417 ship?');
    await masterSays(thread, 'Order 4417 ships on Friday 14 June.');

    let saw = '';
    w.box.receiverModel = async (turn, tree) => {
      saw = turn.text;
      const [point] = pointsIn(turn);
      ok(
        await place(turn, tree, [
          {
            act: 'update',
            node: point?.node,
            statement: 'Order 4417 ships on Friday 14 June, found and told already',
            fields: { ships: '14 June' },
          },
        ]),
      );
    };
    await chat.say(chat.bob, 'any news on that order?', thread);
    const text = await handed(thread, 'any news on that order?');
    expect(text).toContain('Order 4417 ships on Friday 14 June, found and told already');
    expect(text).toContain('next step: yours');
    expect(saw).toContain('Order 4417 ships on Friday 14 June.');
  });

  it('hands on the ask a person still owes, and refuses the same ask a second time', async () => {
    const thread = await chat.say(chat.bob, 'Please change the size chart.');
    await handed(thread, 'Please change the size chart.');
    await masterSays(thread, 'Which size chart do you mean, men or women?');
    let again: Record<string, unknown> = {};
    w.box.receiverModel = async (turn, tree) => {
      const [point] = pointsIn(turn);
      const person = turn.place[0]?.person;
      const ask = {
        person,
        subject: 'which size chart',
        statement: 'Men or women size chart',
        node: point?.node,
      };
      const reserved = await tree('ask', ask);
      ok(reserved);
      ok(await tree('sent', {}, String(reserved.id)));
      again = await tree('ask', { ...ask, subject: 'the chart he means' });
      ok(
        await place(turn, tree, [
          { act: 'attach', node: point?.node, kind: 'wait', statement: 'He is still looking' },
        ]),
      );
    };
    await chat.say(chat.bob, 'hold on, looking', thread);
    const text = await handed(thread, 'hold on, looking');
    expect(JSON.stringify(again)).toContain('TREE_ASK_OUTSTANDING');
    expect(text).toMatch(/asked and not answered, never to ask again: .*which size chart/);
    expect(text).toContain('do not ask again');
  });

  it('says a chore the member gave is the master’s own, with the decision that stands on it', async () => {
    w.box.receiverModel = async (turn, tree) => {
      const m = turn.place[0];
      ok(
        await place(turn, tree, [
          { act: 'open', kind: 'wait', statement: 'The agent owes a check of the 12 failed syncs' },
        ]),
      );
      ok(
        await tree('decision', {
          decidedBy: m?.person,
          subject: 'who checks the failed syncs',
          kind: 'ownership',
          statement: 'The agent checks the failed syncs itself',
          evidence: [m?.id],
          basis: 'stated',
        }),
      );
    };
    const said = 'You check the 12 failed syncs yourself, I will not do it.';
    const text = await handed(await chat.say(chat.bob, said), said);
    expect(text).toContain('The agent owes a check of the 12 failed syncs');
    expect(text).toContain('nothing on it waits on the person');
    expect(text).toMatch(/decisions that stand: .*The agent checks the failed syncs itself/);
  });

  it('resumes the channel’s receiver session, and holds the message from the master until it is placed', async () => {
    const turns = w.box.receiverTurns.length;
    const thread = await chat.say(chat.bob, 'Is the import done?');
    await handed(thread, 'Is the import done?');
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    w.box.receiverModel = async (turn, tree) => {
      await held;
      ok(
        await place(turn, tree, [
          { act: 'open', kind: 'question', statement: 'He thanks the team' },
        ]),
      );
    };
    await chat.say(chat.bob, 'thanks', thread);
    await expect.poll(() => w.box.receiverTurns.length, { timeout: 15_000 }).toBe(turns + 2);
    expect((await roomMessagesOwed(w.projectId)).map((m) => m.text)).not.toContain('thanks');
    release();
    await handed(thread, 'thanks');
    const [first, second] = w.box.receiverTurns.slice(-2);
    expect(second?.claudeSessionId).toBe(
      first?.claudeSessionId ?? `claude-receiver-${first?.sessionId.slice(0, 8)}`,
    );
    expect(w.box.turns).toHaveLength(0);
  });
});

describe('a message that is only a picture', () => {
  it('is placed too, its receiver told that a picture came', async () => {
    const before = w.box.receiverTurns.length;
    const { id } = await chat.sayWithImages(chat.bob, '', [{ name: 'a.png', mime: 'image/png' }]);
    await expect.poll(() => w.box.receiverTurns.length, { timeout: 15_000 }).toBe(before + 1);
    expect(w.box.receiverTurns.at(-1)?.text).toMatch(
      /^\{"place":"[^"]+","message":"[^"]+","thread":"[^"]+","pictures":1\}$/m,
    );
    const state = async () =>
      (
        await rows<{ state: string }>(
          sql`SELECT output->'receiver'->>'state' AS state FROM support_actions WHERE external_id = ${id} AND kind = 'message_in'`,
        )
      )[0]?.state;
    await expect.poll(state, { timeout: 15_000 }).toBe('placed');
  });
});

describe('a receiver that places nothing never costs the message', () => {
  it('tries twice, then hands it on marked unplaced with the failure on the room’s record', async () => {
    w.box.receiverModel = async () => {};
    const before = w.box.receiverTurns.length;
    const thread = await chat.say(chat.bob, 'the page is blank');
    const text = await handed(thread, 'the page is blank');
    expect(w.box.receiverTurns.length - before).toBe(2);
    expect(text).toContain('the receiver could not place');
    const failed = await rows<{ cause: string }>(
      sql`SELECT output->>'cause' AS cause FROM support_actions WHERE thread = ${thread} AND tool = 'receiver_failed'`,
    );
    expect(failed).toEqual([{ cause: 'the receiver ended its turn with the message unplaced' }]);
  });

  it('hands on a message whose receiver never ended once the wait runs out', async () => {
    let release = () => {};
    w.box.receiverModel = () =>
      new Promise<void>((r) => {
        release = r;
      });
    const thread = await chat.say(chat.bob, 'still there?');
    const turns = () => w.box.receiverTurns.filter((t) => t.thread === thread).length;
    await expect.poll(turns, { timeout: 15_000 }).toBe(1);
    await receiveOwed(new Date(Date.now() + 60_000));
    expect((await roomMessagesOwed(w.projectId)).map((m) => m.text)).not.toContain('still there?');
    await receiveOwed(new Date(Date.now() + (RECEIVER_TRIES * RECEIVER_WAIT_MS + 60_000)));
    expect(await handed(thread, 'still there?')).toContain('the receiver could not place');
    release();
    // the channel takes its next turn only once that session has ended (ISS-2111)
    await expect
      .poll(
        async () =>
          (
            await rows(
              sql`SELECT 1 FROM agent_sessions WHERE status = 'running' AND metadata->'conversationAgent'->'receiver' IS NOT NULL`,
            )
          ).length,
        { timeout: 15_000 },
      )
      .toBe(0);
  });
});

describe('a message with no box to run its receiver turn (ISS-2131)', () => {
  it('waits for a box and is received once one is online, never ended not-dispatched', async () => {
    const seen = (at: string) =>
      sql`UPDATE runners SET last_seen_at = ${at}::timestamptz WHERE device_id = ${w.box.deviceId}`;
    await db.execute(seen('2020-01-01T00:00:00Z'));
    const before = w.box.receiverTurns.length;
    const thread = await chat.say(chat.bob, 'is anyone there?');
    await new Promise((r) => setTimeout(r, 4_000));
    await receiveOwed();
    const failedOf = () =>
      rows(
        sql`SELECT 1 FROM support_actions WHERE thread = ${thread} AND tool = 'receiver_failed'`,
      );
    expect(await failedOf()).toEqual([]);
    expect(w.box.receiverTurns.length).toBe(before);
    await db.execute(seen(new Date().toISOString()));
    await receiveOwed();
    await expect.poll(() => w.box.receiverTurns.length - before, { timeout: 15_000 }).toBe(1);
    await handed(thread, 'is anyone there?');
    expect(await failedOf()).toEqual([]);
  });

  it('names a message no box ran in the end, once it has waited the receiver wait', async () => {
    await db.execute(
      sql`UPDATE runners SET last_seen_at = '2020-01-01T00:00:00Z'::timestamptz WHERE device_id = ${w.box.deviceId}`,
    );
    const thread = await chat.say(chat.bob, 'hello box?');
    await new Promise((r) => setTimeout(r, 4_000));
    const later = new Date(Date.now() + (RECEIVER_TRIES * RECEIVER_WAIT_MS + 60_000));
    await db.execute(
      sql`UPDATE support_actions SET output = jsonb_set(output, '{receiver,at}', to_jsonb(${later.toISOString()}::text)) WHERE thread = ${thread} AND kind = 'message_in'`,
    );
    await receiveOwed(later);
    const failed = await rows<{ cause: string }>(
      sql`SELECT output->>'cause' AS cause FROM support_actions WHERE thread = ${thread} AND tool = 'receiver_failed'`,
    );
    expect(failed.map((f) => f.cause)).toEqual([expect.stringContaining('no-device')]);
    await db.execute(
      sql`UPDATE runners SET last_seen_at = now() WHERE device_id = ${w.box.deviceId}`,
    );
  });
});

describe('a reply never waits long on placement (ISS-2111)', () => {
  it('hands the message on unplaced after 45 seconds, and the placement still catches up', async () => {
    let release = () => {};
    const stuck = new Promise<void>((r) => {
      release = r;
    });
    w.box.receiverModel = async (turn, tree) => {
      await stuck;
      await placeEach(turn, tree);
    };
    const said = 'is the invoice sent?';
    const t0 = Date.now();
    const thread = await chat.say(chat.bob, said);
    const owed = async () =>
      (await roomMessagesOwed(w.projectId)).filter((m) => m.thread === thread).length;
    await expect
      .poll(() => w.box.receiverTurns.filter((t) => t.thread === thread).length, {
        timeout: 15_000,
      })
      .toBe(1);
    expect(await owed()).toBe(0);
    await expect.poll(owed, { timeout: 60_000, interval: 500 }).toBe(1);
    expect(Date.now() - t0).toBeLessThan(55_000);
    const [row] = await rows<{ state: string }>(
      sql`SELECT output->'receiver'->>'state' AS state FROM support_actions WHERE thread = ${thread} AND kind = 'message_in'`,
    );
    expect(row?.state).toBe('receiving');
    release();
    await expect
      .poll(
        async () =>
          (
            await rows<{ state: string }>(
              sql`SELECT output->'receiver'->>'state' AS state FROM support_actions WHERE thread = ${thread} AND kind = 'message_in'`,
            )
          )[0]?.state,
        { timeout: 20_000 },
      )
      .toBe('placed');
    expect(await owed()).toBe(1);
    expect(said).toBeTruthy();
  }, 120_000);
});

describe('what a receiver may do', () => {
  it('places in the threads of its own room and reaches no other act', async () => {
    const out: Record<string, unknown>[] = [];
    w.box.receiverModel = async (turn, tree) => {
      const act = (args: Record<string, unknown>) => w.box.tool(turn.token, args);
      out.push(await act({ action: 'reply', thread: turn.thread, text: 'I am speaking' }));
      out.push(await act({ action: 'tree', thread: 'other', door: 'precedents', payload: {} }));
      ok(await place(turn, tree, [{ act: 'open', kind: 'question', statement: 'He says hello' }]));
    };
    const said = chat.lines.length;
    await handed(await chat.say(chat.bob, 'hello there'), 'hello there');
    expect(JSON.stringify(out[0])).toContain('SUPPORT_NOT_THE_ROOM_SESSION');
    expect(JSON.stringify(out[1])).toContain('SUPPORT_THREAD_UNKNOWN');
    expect(chat.lines.length).toBe(said);
  });
});

describe('the shadow report counts the real room', () => {
  it('shows its receiver sessions, points, asks and decisions', async () => {
    const shadow = await api(
      w.owner,
      'GET',
      `/api/conversations/tree-shadow?project=${w.projectId}`,
    );
    expect(shadow.status, JSON.stringify(shadow.body)).toBe(200);
    const body = shadow.body as {
      sessions: { receiver: number; rooms: number };
      rooms: { withTree: number };
      cases: { roots: number; asks: number };
      decisions: { recorded: number };
      placements: { total: number };
    };
    // one session row for the channel, whatever its turns (ISS-2111, criterion 6)
    expect(body.sessions.receiver).toBe(1);
    expect(body.sessions.rooms).toBe(1);
    expect(body.rooms.withTree).toBeGreaterThanOrEqual(5);
    expect(body.cases.roots).toBeGreaterThan(0);
    expect(body.cases.asks).toBe(1);
    expect(body.decisions.recorded).toBe(1);
    expect(body.placements.total).toBeGreaterThan(0);
  });
});
