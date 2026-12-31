/**
 * @direct-test-of packages/core/src/support/case-events.ts
 * @direct-test-of packages/core/src/support/reply-investigation.ts
 * @direct-test-of packages/core/src/support/delivery.ts
 * @direct-test-of packages/core/src/support/dispatch.ts
 * @direct-test-of packages/core/src/support/master-tell.ts
 * @direct-test-of packages/core/src/support/reply-metrics.ts
 * @direct-test-of packages/core/src/support/reply-case-figures.ts
 */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { deliverWaiting } from '../../src/support/dispatch.js';
import { barBreaches, readRoomReplyMetrics } from '../../src/support/reply-metrics.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// ISS-1535 part B (REQ-111, REQ-112; owner 2026-12-03: "it is spamming terribly"). Master answers,
// handed facts and results each opened a turn of their own, and each turn could post again. They are
// the case's events now: held for a settle window, and one burst of N is one turn. A person's message
// does not wait on the window and takes the held events with it. A master's ask is a case, and the case's own
// follow-up wakes its seat when no answer comes. An outcome post with no tool-backed investigation
// is measured per room and named (`no_investigation`); nothing is refused.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  await w.bind({ product: 'HR desk', readers: 'team', grants: { abilities: ['file_items'] } });
}, 120_000);

afterAll(() => w.stop());

const tell = (body: unknown) =>
  api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-tells`, body);

/** The turns the session is handed, each with the forge notes and member messages it carried. */
function recordTurns() {
  const turns: { notes: string[]; members: string[] }[] = [];
  w.box.idleTurnsAct = false;
  w.box.model = async (turn) => {
    turns.push({
      notes: turn.messages.filter((m) => m.from === 'forge').map((m) => m.text),
      members: turn.messages.filter((m) => typeof m.from !== 'string').map((m) => m.text),
    });
  };
  return turns;
}

/** `alice` writes `text` and the session takes it with no word said. */
async function opened(text: string): Promise<string> {
  await w.settleWarm();
  const taken: string[] = [];
  w.box.model = async (turn) => {
    for (const m of turn.messages) if (typeof m.from !== 'string') taken.push(m.thread);
  };
  const id = await chat.say(chat.alice, text);
  await expect.poll(() => taken.length, { timeout: 15_000 }).toBeGreaterThan(0);
  return id;
}

/** The moment the window ends, as the clock would bring it: every held event of the room is due. */
const windowEnds = () =>
  db.execute(
    sql`UPDATE support_actions SET output = output || jsonb_build_object('settleAt', to_char(now() - interval '1 second', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
        WHERE kind = 'message_in' AND delivered_at IS NULL AND output ? 'settleAt'`,
  );

const roomId = async () =>
  String((await rows<{ id: string }>(sql`SELECT id FROM support_rooms LIMIT 1`))[0]?.id);

describe('ISS-1535 part B: a burst of case events is one turn', () => {
  it('holds three master tells in one thread through the window and hands them as ONE turn', async () => {
    const thread = await opened('Phiếu in vẫn lỗi, khi nào xong?');
    await w.settleWarm();
    process.env.SUPPORT_CASE_SETTLE_SECONDS = '120';
    try {
      const turns = recordTurns();
      for (const facts of ['First fact of the case.', 'Second fact.', 'Third fact, the last.']) {
        const res = await tell({ thread, facts });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
      }
      // inside the window: nothing is handed, and the three wait as one held burst
      await deliverWaiting(await roomId());
      await new Promise((r) => setTimeout(r, 1_500));
      expect(turns).toEqual([]);
      const waiting = await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM support_actions WHERE kind = 'message_in' AND delivered_at IS NULL AND output ? 'settleAt'`,
      );
      expect(waiting[0]?.n).toBe(3);
      // the window ends: the sweep's hand-over takes the burst as one turn
      await windowEnds();
      await deliverWaiting(await roomId());
      await expect.poll(() => turns.length, { timeout: 15_000 }).toBe(1);
      await new Promise((r) => setTimeout(r, 1_500));
      expect(turns).toHaveLength(1);
      expect(turns[0]?.notes).toHaveLength(3);
      expect(turns[0]?.notes.join('\n')).toContain('Third fact, the last.');
    } finally {
      process.env.SUPPORT_CASE_SETTLE_SECONDS = '0';
      w.box.idleTurnsAct = true;
    }
  });

  it("a person's message does not wait on the window and takes the held event with it as the case's context", async () => {
    const thread = await opened('Và cột màu nữa?');
    await w.settleWarm();
    process.env.SUPPORT_CASE_SETTLE_SECONDS = '120';
    try {
      const turns = recordTurns();
      expect((await tell({ thread, facts: 'Held fact for the case.' })).status).toBe(200);
      await new Promise((r) => setTimeout(r, 1_000));
      expect(turns).toEqual([]);
      await chat.say(chat.alice, 'Có tin gì chưa?', thread);
      await expect.poll(() => turns.length, { timeout: 15_000 }).toBe(1);
      expect(turns[0]?.members.join(' ')).toContain('Có tin gì chưa?');
      expect(turns[0]?.notes.join('\n')).toContain('Held fact for the case.');
    } finally {
      process.env.SUPPORT_CASE_SETTLE_SECONDS = '0';
      w.box.idleTurnsAct = true;
    }
  });
});

describe('ISS-1535 part B: an outcome post with no investigation is measured and named', () => {
  it('names no_investigation for a room whose outcome post has no look, read or ask in its turn, and not for one that has', async () => {
    const thread = await opened('Cột size còn không?');
    const [room] = await rows<{ id: string; rid: string; project_id: string; session_id: string }>(
      sql`SELECT id, rid, project_id, session_id FROM support_rooms LIMIT 1`,
    );
    const turn = (n: string) => `00000000-0000-4000-8000-00000000000${n}`;
    const reply = (turnId: string, text: string) =>
      db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, session_id, turn_id, created_at)
        VALUES (${room?.id}::uuid, ${room?.project_id}::uuid, ${thread}, 'reply', 'session', ${JSON.stringify({ text })}::jsonb, ${room?.session_id}::uuid, ${turnId}::uuid, now() + interval '1 second')`);
    // the planted red: an outcome with nothing behind it
    await reply(turn('1'), 'Cột size đã có từ tối qua.');
    const since = new Date(Date.now() - 3_600_000);
    const until = new Date(Date.now() + 3_600_000);
    const planted = await readRoomReplyMetrics(since, until, room?.project_id);
    const mine = planted.find((m) => m.room === room?.rid);
    expect(mine?.uninvestigatedOutcomes).toBe(1);
    expect(barBreaches(planted).filter((b) => b.rule === 'no_investigation')).toEqual([
      expect.objectContaining({ room: room?.rid, rule: 'no_investigation' }),
    ]);
    // the same room with a look in the turn behind its outcome raises nothing more
    await db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, session_id, turn_id)
      VALUES (${room?.id}::uuid, ${room?.project_id}::uuid, ${thread}, 'operation', 'session', 'look', ${room?.session_id}::uuid, ${turn('2')}::uuid)`);
    await reply(turn('2'), 'Cột màu hiện đúng như bạn thấy.');
    // and an ask of the person is no outcome
    await reply(turn('3'), 'Bạn muốn xuất theo ngày hay theo tuần?');
    const after = await readRoomReplyMetrics(since, until, room?.project_id);
    expect(after.find((m) => m.room === room?.rid)?.uninvestigatedOutcomes).toBe(1);
  });

  it('reads a reply behind a master result handed into its thread as investigated, and one behind any other core note as not', async () => {
    const thread = await opened('Yêu cầu của tôi đến đâu rồi?');
    const [room] = await rows<{ id: string; rid: string; project_id: string; session_id: string }>(
      sql`SELECT id, rid, project_id, session_id FROM support_rooms LIMIT 1`,
    );
    const turn = (n: string) => `00000000-0000-4000-8000-00000000010${n}`;
    const since = new Date(Date.now() - 3_600_000);
    const until = new Date(Date.now() + 3_600_000);
    const mine = async () =>
      (await readRoomReplyMetrics(since, until, room?.project_id)).find((m) => m.room === room?.rid)
        ?.uninvestigatedOutcomes ?? 0;
    const handIn = (at: string, externalId: string, input: object, tool?: string) =>
      db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, external_id, delivered_at, created_at)
        VALUES (${room?.id}::uuid, ${room?.project_id}::uuid, ${thread}, 'message_in', 'core', ${tool ?? null}, ${JSON.stringify(input)}::jsonb, ${externalId}, now() + ${at}::interval, now() + ${at}::interval)`);
    const reply = (turnId: string, at: string, text: string) =>
      db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, session_id, turn_id, created_at)
        VALUES (${room?.id}::uuid, ${room?.project_id}::uuid, ${thread}, 'reply', 'session', ${JSON.stringify({ text })}::jsonb, ${room?.session_id}::uuid, ${turnId}::uuid, now() + ${at}::interval)`);
    const base = await mine();
    // the live shape: the master's feedback result as a core note, a result_told act, one reply, no other act
    await handIn('10 seconds', 'result:planted-1', {
      note: 'Invented result: the item was triaged.',
    });
    await db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, created_at)
      VALUES (${room?.id}::uuid, ${room?.project_id}::uuid, ${thread}, 'result_told', 'core', '{}'::jsonb, now() + interval '10 seconds')`);
    await reply(turn('1'), '11 seconds', 'Invented: it is triaged and filed.');
    expect(await mine()).toBe(base);
    // a case answer handed in is a master's answer too
    await handIn(
      '20 seconds',
      'case-answer:planted:1',
      { note: 'Invented answer.', case: 'c' },
      'case_answered',
    );
    await reply(turn('2'), '21 seconds', 'Invented: the case is answered.');
    expect(await mine()).toBe(base);
    // negative: a core note that is neither (a reminder, a receipt) backs no outcome post
    await handIn('30 seconds', 'other:planted-3', { note: 'Invented reminder.' });
    await reply(turn('3'), '31 seconds', 'Invented: nothing to add.');
    expect(await mine()).toBe(base + 1);
  });
});

describe('ISS-1535 c5: turns and posts internal events start are counted, and a waiting post they start is named', () => {
  it('planted red: a handed core event starts a turn whose only post says it is waiting, named internal_progress_post', async () => {
    const thread = await opened('Is the size column back?');
    const [room] = await rows<{ id: string; rid: string; project_id: string; session_id: string }>(
      sql`SELECT id, rid, project_id, session_id FROM support_rooms LIMIT 1`,
    );
    const since = new Date(Date.now() - 3_600_000);
    const until = new Date(Date.now() + 3_600_000);
    const mine = async () =>
      (await readRoomReplyMetrics(since, until, room?.project_id)).find(
        (m) => m.room === room?.rid,
      );
    const reply = (turnId: string, at: string, text: string) =>
      db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, session_id, turn_id, created_at)
        VALUES (${room?.id}::uuid, ${room?.project_id}::uuid, ${thread}, 'reply', 'session', ${JSON.stringify({ text })}::jsonb, ${room?.session_id}::uuid, ${turnId}::uuid, now() + ${at}::interval)`);
    const before = await mine();
    await reply(
      '00000000-0000-4000-8000-000000000201',
      '35 seconds',
      'Invented: the size column is back.',
    );
    await db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, output, external_id, delivered_at, created_at)
      VALUES (${room?.id}::uuid, ${room?.project_id}::uuid, ${thread}, 'message_in', 'core', ${JSON.stringify({ note: 'Invented case answer.' })}::jsonb, '{"path":"send"}'::jsonb, 'case-answer:planted:c5', now() + interval '40 seconds', now() + interval '40 seconds')`);
    await reply(
      '00000000-0000-4000-8000-000000000202',
      '41 seconds',
      'Still waiting for the team to confirm.',
    );
    const after = await mine();
    expect(after?.internalTurns).toBe((before?.internalTurns ?? 0) + 1);
    expect(after?.internalPostingTurns).toBe((before?.internalPostingTurns ?? 0) + 1);
    expect(after?.internalPosts).toBe((before?.internalPosts ?? 0) + 1);
    expect(after?.internalProgressPosts).toBe((before?.internalProgressPosts ?? 0) + 1);
    expect(after?.waiting).toBe((before?.waiting ?? 0) + 1);
    expect(
      barBreaches(after ? [after] : []).filter((b) => b.rule === 'internal_progress_post'),
    ).toEqual([expect.objectContaining({ room: room?.rid, rule: 'internal_progress_post' })]);
  });
});
