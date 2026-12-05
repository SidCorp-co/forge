/**
 * @direct-test-of packages/core/src/support/tell-outcome.ts
 * @direct-test-of packages/core/src/support/master-tell.ts
 * @direct-test-of packages/core/src/support/reply-unposted-tells.ts
 * @direct-test-of packages/core/src/support/dispatch.ts
 * @direct-test-of packages/core/src/support/edit-tool.ts
 * @direct-test-of packages/core/src/support/reply-tell-bars.ts
 */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { EDIT_ACT_CARDS } from '../../src/support/edit-cards.js';
import { masterToldNote } from '../../src/support/master-tell.js';
import { barBreaches, readRoomReplyMetrics } from '../../src/support/reply-metrics.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// ISS-1585: master-tells answered `told: true` while the room's bot posted nothing. A hand-over of
// facts is recorded and offered to the bot's turn; the turn can be held (a settle window), take it and
// end with no word, stay silent by decision, or have its post refused by the door. Each of these ended
// the same way, `told: true` and an empty thread, with nothing the master could read. `told` now means
// a post landed; every other answer carries the hand-over's id and state, and
// `GET …/master-tells/:tellId` reads its outcome, silence and refusals by name.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  // a room its product's users read: the post door's screens (interim, internal words) apply
  await w.bind({ product: 'Order desk', grants: { abilities: ['file_items'] } });
}, 120_000);

afterAll(() => w.stop());

type Told = {
  told: boolean;
  tellId?: string;
  state?: string;
  reason?: string;
  refusal?: string;
  outcome?: string;
};

const tell = async (thread: string, facts: string) => {
  const res = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-tells`, {
    thread,
    facts,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as unknown as Told;
};

const outcomeOf = async (tellId: string) => {
  const res = await api(
    w.owner,
    'GET',
    `/api/projects/${w.projectId}/support/master-tells/${tellId}`,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as unknown as Told;
};

/** `alice` writes and the session takes it with no word said; the thread is returned. */
async function opened(text: string): Promise<string> {
  await w.settleWarm();
  const taken: string[] = [];
  w.box.model = async (turn) => {
    for (const m of turn.messages) if (typeof m.from !== 'string') taken.push(m.thread);
  };
  const id = await chat.say(chat.alice, text);
  await expect.poll(() => taken.length, { timeout: 15_000 }).toBeGreaterThan(0);
  await w.settleWarm();
  return id;
}

const postsIn = async (thread: string) => (await w.linesIn(thread)).length;

/** What a master hears for a thread that took no bot post is never `told`. */
const neverToldWithNothingPosted = async (thread: string, answer: Told) => {
  const posted = await postsIn(thread);
  expect(
    answer.told === true && posted === 0,
    `master-tells answered told: true for thread ${thread} while the bot posted ${posted} line(s)`,
  ).toBe(false);
};

describe('ISS-1585: a hand-over that ends with nothing posted is never answered told', () => {
  it('a hand-over held in the case window is queued, not told, and its outcome route says why', async () => {
    const thread = await opened('Phiếu in vẫn lỗi, khi nào xong?');
    process.env.SUPPORT_CASE_SETTLE_SECONDS = '120';
    try {
      const answer = await tell(thread, 'The print fix is live since this morning; print again.');
      await neverToldWithNothingPosted(thread, answer);
      expect(answer, JSON.stringify(answer)).toMatchObject({ told: false, state: 'queued' });
      expect(answer.tellId).toBeTruthy();
      expect(answer.outcome).toContain(`/support/master-tells/${answer.tellId}`);
      const read = await outcomeOf(String(answer.tellId));
      expect(read).toMatchObject({ state: 'queued', told: false });
      expect(read.reason).toContain('quiet window');
    } finally {
      process.env.SUPPORT_CASE_SETTLE_SECONDS = '0';
    }
  });

  it('a turn that read the facts and ended with no word is stayed_silent, recorded and counted', async () => {
    const thread = await opened('Cột size còn không?');
    w.box.idleTurnsAct = false;
    w.box.model = async () => {};
    try {
      const answer = await tell(thread, 'The size column is back in the export.');
      await neverToldWithNothingPosted(thread, answer);
      expect(answer, JSON.stringify(answer)).toMatchObject({ told: false, state: 'stayed_silent' });
      expect(answer.reason).toContain('ended_without_post');
      const read = await outcomeOf(String(answer.tellId));
      expect(read).toMatchObject({ state: 'stayed_silent', told: false });
      // the silence is on the turn's record, where the audit counts it
      await expect
        .poll(
          async () =>
            (
              await rows<{ n: number }>(
                sql`SELECT count(*)::int AS n FROM support_actions WHERE kind = 'refused' AND tool = 'tell_unposted' AND output->>'tell' = ${String(answer.tellId)}`,
              )
            )[0]?.n,
          { timeout: 10_000 },
        )
        .toBe(1);
      const [room] = await rows<{ rid: string; project_id: string }>(
        sql`SELECT rid, project_id FROM support_rooms LIMIT 1`,
      );
      const metrics = await readRoomReplyMetrics(
        new Date(Date.now() - 3_600_000),
        new Date(Date.now() + 3_600_000),
        room?.project_id,
      );
      const mine = metrics.find((m) => m.room === room?.rid);
      expect(mine?.unpostedTells).toBeGreaterThanOrEqual(1);
      expect(barBreaches(metrics).some((b) => b.rule === 'tell_unposted')).toBe(true);
    } finally {
      w.box.idleTurnsAct = true;
    }
  });

  it("a bot that chose silence is stayed_silent with the bot's own reason", async () => {
    const thread = await opened('Đơn 1042 đã giao chưa?');
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from === 'forge') {
          await act({ action: 'silent', thread: m.thread, reason: 'the person already got this' });
        }
      }
    };
    const answer = await tell(thread, 'Order 1042 shipped yesterday.');
    await neverToldWithNothingPosted(thread, answer);
    expect(answer, JSON.stringify(answer)).toMatchObject({ told: false, state: 'stayed_silent' });
    expect(answer.reason).toContain('the person already got this');
  });

  it("a post the door refuses is failed, naming the refusal's code", async () => {
    const thread = await opened('Lỗi in đã sửa chưa?');
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from === 'forge') {
          await act({
            action: 'reply',
            thread: m.thread,
            text: 'Đã sửa trong ISS-1234, bạn in lại nhé.',
          });
        }
      }
    };
    const answer = await tell(thread, 'The print fix is live; print again.');
    await neverToldWithNothingPosted(thread, answer);
    expect(answer, JSON.stringify(answer)).toMatchObject({ told: false, state: 'failed' });
    expect(answer.refusal).toBe('SUPPORT_INTERNAL_CODE');
    expect(await outcomeOf(String(answer.tellId))).toMatchObject({
      state: 'failed',
      refusal: 'SUPPORT_INTERNAL_CODE',
    });
  });

  it('a slow turn answers woken with the route, and the route reads posted once the bot posts', async () => {
    const thread = await opened('Có tin gì về phiếu in chưa?');
    process.env.SUPPORT_TELL_WAIT_MS = '300';
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from !== 'forge') continue;
        await held;
        await act({
          action: 'reply',
          thread: m.thread,
          text: 'Phiếu in đã sửa xong, bạn in lại giúp mình nhé.',
        });
      }
    };
    try {
      const answer = await tell(thread, 'The print fix is live; print again.');
      expect(answer, JSON.stringify(answer)).toMatchObject({ told: false, state: 'woken' });
      release();
      await expect
        .poll(async () => (await outcomeOf(String(answer.tellId))).state, { timeout: 15_000 })
        .toBe('posted');
      expect(await outcomeOf(String(answer.tellId))).toMatchObject({ told: true });
    } finally {
      process.env.SUPPORT_TELL_WAIT_MS = '';
      release();
    }
  });

  it('a turn that posts answers told', async () => {
    const thread = await opened('Phiếu in thế nào rồi?');
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from === 'forge') {
          await act({
            action: 'reply',
            thread: m.thread,
            text: 'Phiếu in đã sửa xong, bạn in lại giúp mình nhé.',
          });
        }
      }
    };
    const answer = await tell(thread, 'The print fix is live; print again.');
    expect(answer, JSON.stringify(answer)).toMatchObject({ told: true, state: 'posted' });
    expect(await postsIn(thread)).toBeGreaterThan(0);
  });

  it('a hand-over dropped past the age bound reads failed HELD_TOO_LONG, and an unknown id is refused by name', async () => {
    const thread = await opened('Còn lỗi cũ không?');
    process.env.SUPPORT_CASE_SETTLE_SECONDS = '120';
    try {
      const answer = await tell(thread, 'The old fault is fixed.');
      await db.execute(
        sql`UPDATE support_actions SET delivered_at = now(), output = output || jsonb_build_object('dropped', jsonb_build_object('at', now()::text, 'why', 'it waited more than 2 hours with no turn answering it')) WHERE id = ${String(answer.tellId)}::uuid`,
      );
      expect(await outcomeOf(String(answer.tellId))).toMatchObject({
        state: 'failed',
        refusal: 'HELD_TOO_LONG',
      });
    } finally {
      process.env.SUPPORT_CASE_SETTLE_SECONDS = '0';
    }
    const missing = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/master-tells/00000000-0000-4000-8000-000000000000`,
    );
    expect(missing.status).toBe(404);
    expect(JSON.stringify(missing.body)).toContain('SUPPORT_TELL_UNKNOWN');
  });
});

describe('ISS-1588: an edit of an earlier post is not a hand-over told', () => {
  it('a tell whose facts reach the room only as an edit of an earlier post reads edited, never stayed_silent, and writes no tell_unposted', async () => {
    // an earlier post of the agent's in the thread, before the tell
    await w.settleWarm();
    let first = '';
    let early = '';
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (typeof m.from === 'string' || early) continue;
        early = m.thread;
        const replied = await act({
          action: 'reply',
          thread: m.thread,
          text: 'Cột size có trong file xuất từ tối nay.',
        });
        first = String(replied.messageId);
      }
    };
    const thread = await chat.say(chat.alice, 'Cột size còn trong file xuất không?');
    await expect.poll(() => first, { timeout: 15_000 }).not.toBe('');
    await w.settleWarm();
    // the tell's turn edits that post and posts nothing new
    w.box.idleTurnsAct = false;
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from !== 'forge') continue;
        await act({
          action: 'edit',
          thread: m.thread,
          message: first,
          text: 'Cột size có trong file xuất từ tối nay; hãy chạy lại file cũ từ mục Sản phẩm.',
        });
      }
    };
    try {
      const answer = await tell(
        thread,
        'Old exports need a re-run from Products to carry the size column.',
      );
      expect(answer, JSON.stringify(answer)).toMatchObject({ told: false, state: 'edited' });
      expect(answer.reason).toContain('not notified');
      const read = await outcomeOf(String(answer.tellId));
      expect(read, JSON.stringify(read)).toMatchObject({
        state: 'edited',
        told: false,
        messageId: first,
      });
      const [none] = await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM support_actions WHERE kind = 'refused' AND tool = 'tell_unposted' AND output->>'tell' = ${String(answer.tellId)}`,
      );
      expect(none?.n, 'an edit-only turn wrote a tell_unposted record').toBe(0);
      // the reply bars still read it
      const [room] = await rows<{ rid: string; project_id: string }>(
        sql`SELECT rid, project_id FROM support_rooms LIMIT 1`,
      );
      const metrics = await readRoomReplyMetrics(
        new Date(Date.now() - 3_600_000),
        new Date(Date.now() + 3_600_000),
        room?.project_id,
      );
      expect(barBreaches(metrics).some((b) => b.rule === 'tell_edited')).toBe(true);
    } finally {
      w.box.idleTurnsAct = true;
    }
  });

  it('a post made after the tell and then edited inside the window still reads posted, not edited', async () => {
    const thread = await opened('Cột size còn không nhỉ?');
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from !== 'forge') continue;
        const replied = await act({
          action: 'reply',
          thread: m.thread,
          text: 'Cột size đã có lại trong file xuất.',
        });
        await act({
          action: 'edit',
          thread: m.thread,
          message: String(replied.messageId),
          text: 'Cột size đã có lại trong file xuất, bạn chạy lại nhé.',
        });
      }
    };
    const answer = await tell(thread, 'The size column is back in the export.');
    expect(answer, JSON.stringify(answer)).toMatchObject({ told: true, state: 'posted' });
  });

  it('the edit card and the tell note teach the window and that new facts are a new post', () => {
    const card = JSON.stringify(EDIT_ACT_CARDS.edit);
    expect(card, 'the edit card names no window').toContain('within 10 minutes');
    expect(card, 'the edit card does not say an edit never carries new facts').toContain(
      'never carries new facts',
    );
    const note = masterToldNote('The size column is back in the export.');
    expect(note, 'the tell note does not say new facts are a new post').toContain(
      'a new post, never an edit',
    );
  });
});

describe('ISS-1585: a later reply in the thread never moves a hand-over to posted', () => {
  /** An unrelated member message in the thread that the bot answers with a post. */
  async function laterReply(thread: string) {
    const before = await postsIn(thread);
    w.box.idleTurnsAct = true;
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (typeof m.from === 'string') continue;
        await act({ action: 'reply', thread: m.thread, text: 'Mình đã xem, bạn đợi chút nhé.' });
      }
    };
    await chat.say(chat.alice, 'Còn gì nữa không ạ?', thread);
    await expect.poll(() => postsIn(thread), { timeout: 20_000 }).toBeGreaterThan(before);
    await w.settleWarm();
  }

  it('an edit-only hand-over keeps reading edited after an unrelated later reply, and counts once', async () => {
    await w.settleWarm();
    let first = '';
    let early = '';
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (typeof m.from === 'string' || early) continue;
        early = m.thread;
        first = String(
          (await act({ action: 'reply', thread: m.thread, text: 'Cột size có trong file xuất.' }))
            .messageId,
        );
      }
    };
    const thread = await chat.say(chat.alice, 'Cột size có trong file xuất không?');
    await expect.poll(() => first, { timeout: 15_000 }).not.toBe('');
    await w.settleWarm();
    w.box.idleTurnsAct = false;
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from !== 'forge') continue;
        await act({
          action: 'edit',
          thread: m.thread,
          message: first,
          text: 'Cột size có trong file xuất; chạy lại file cũ từ mục Sản phẩm.',
        });
      }
    };
    const answer = await tell(thread, 'Old exports need a re-run to carry the size column.');
    expect(answer).toMatchObject({ told: false, state: 'edited' });
    // the turn's end wrote its record, so the state is the turn's own
    await expect
      .poll(
        async () =>
          (
            await rows<{ n: number }>(
              sql`SELECT count(*)::int AS n FROM support_actions WHERE kind = 'refused' AND tool = 'tell_ended' AND output->>'tell' = ${String(answer.tellId)} AND output->>'state' = 'edited'`,
            )
          )[0]?.n,
        { timeout: 10_000 },
      )
      .toBe(1);
    await laterReply(thread);
    expect(await outcomeOf(String(answer.tellId))).toMatchObject({ state: 'edited', told: false });
    const [room] = await rows<{ project_id: string }>(
      sql`SELECT project_id FROM support_rooms LIMIT 1`,
    );
    const metrics = await readRoomReplyMetrics(
      new Date(Date.now() - 3_600_000),
      new Date(Date.now() + 3_600_000),
      room?.project_id,
    );
    expect(barBreaches(metrics).some((b) => b.rule === 'tell_edited')).toBe(true);
  });

  it('a hand-over from before outcomes were recorded reads not_recorded after a later reply, never posted', async () => {
    const thread = await opened('Đơn 77 bao giờ giao?');
    w.box.idleTurnsAct = false;
    w.box.model = async () => {};
    const answer = await tell(thread, 'Order 77 ships tomorrow.');
    expect(answer).toMatchObject({ state: 'stayed_silent' });
    // the record is made before the deploy that wrote records: take it away, and age the turn's end
    await expect
      .poll(
        async () =>
          (
            await rows<{ n: number }>(
              sql`SELECT count(*)::int AS n FROM support_actions WHERE tool = 'tell_unposted' AND output->>'tell' = ${String(answer.tellId)}`,
            )
          )[0]?.n,
        { timeout: 10_000 },
      )
      .toBe(1);
    await laterReply(thread);
    await db.execute(
      sql`DELETE FROM support_actions WHERE tool = 'tell_unposted' AND output->>'tell' = ${String(answer.tellId)}`,
    );
    await db.execute(
      sql`UPDATE agent_sessions SET updated_at = now() - interval '10 minutes' WHERE id = (SELECT session_id FROM support_rooms LIMIT 1)`,
    );
    const read = await outcomeOf(String(answer.tellId));
    expect(read, JSON.stringify(read)).toMatchObject({ state: 'not_recorded', told: false });
    expect(read.reason).toContain('before outcomes were recorded');
  });
});
