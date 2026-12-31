/**
 * ISS-1606 (REQ-120 BC-1): a master's answer to a room agent's case reaches the asking thread as a
 * turn of its own, so the person is not made to write again to hear it. `case_wait` holds at most 30 s
 * and the master-wake consumer wakes master seats only, so before this nothing started a turn there.
 * The answer is a core `message_in` in the asking thread (the one path a master's tell takes,
 * `case-events.ts:recordCaseEvent`); core posts nothing, the agent says it in its own words.
 *
 * @direct-test-of packages/core/src/support/case-answer.ts
 * @direct-test-of packages/core/src/cases/service.ts
 * @direct-test-of packages/core/src/support/case-untold.ts
 */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { owedLine } from '../../src/masters/owed.js';
import { composeOwed } from '../../src/masters/owed-compose.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  await w.bind({ product: 'HR desk', readers: 'team', grants: { abilities: ['file_items'] } });
}, 120_000);

afterAll(() => w.stop());

type Out = Record<string, unknown>;

/** `alice` writes; the session opens a case from that thread, waiting on the master. Answers the case id and thread. */
async function askedCase(text: string, title: string): Promise<{ id: string; thread: string }> {
  await w.settleWarm();
  let opened: { id: string; thread: string } | null = null;
  w.box.model = async (turn, act) => {
    for (const m of turn.messages) {
      if (typeof m.from === 'string' || opened || !m.text.includes(text)) continue;
      const out = (await act({
        action: 'case_say',
        thread: m.thread,
        title,
        body: 'The person asks whether the label printer is down.',
        waitOn: { role: 'master' },
      })) as Out;
      const value = (out.structuredContent ?? out) as { id?: string };
      expect(value.id, JSON.stringify(out)).toBeTruthy();
      opened = { id: String(value.id), thread: m.thread };
    }
  };
  await chat.say(chat.alice, text);
  await expect.poll(() => opened, { timeout: 20_000 }).not.toBeNull();
  await w.settleWarm();
  return opened as unknown as { id: string; thread: string };
}

const masterSays = (caseId: string, body: string) =>
  api(w.owner, 'POST', `/api/cases/${caseId}/messages`, { as: 'master', body });

/** `alice` writes; the session asks to keep the work moving from that thread. Answers the thread. */
async function nudgedFrom(text: string, nudge: string): Promise<{ thread: string; out: Out }> {
  await w.settleWarm();
  let seen: { thread: string; out: Out } | null = null;
  w.box.model = async (turn, act) => {
    for (const m of turn.messages) {
      if (typeof m.from === 'string' || seen || !m.text.includes(text)) continue;
      const out = (await act({
        action: 'keep_moving',
        thread: m.thread,
        do: 'nudge',
        text: nudge,
      })) as Out;
      seen = { thread: m.thread, out };
    }
  };
  await chat.say(chat.alice, text);
  await expect.poll(() => seen, { timeout: 20_000 }).not.toBeNull();
  await w.settleWarm();
  return seen as unknown as { thread: string; out: Out };
}

describe('ISS-1606: a case opened by keep_moving from a stall thread answers back into that thread', () => {
  it('records the ask on its thread, so the master’s answer starts a turn there and core posts nothing', async () => {
    const first = await nudgedFrom('Đơn đồng bộ đứng yên?', 'Land the finished sync work.');
    const caseId = (first.out.case ??
      (first.out.structuredContent as Out | undefined)?.case) as string;
    expect(caseId, JSON.stringify(first.out)).toBeTruthy();
    // the standing case takes a second nudge from another thread: the latest ask is the one answered
    const second = await nudgedFrom('Vẫn chưa xong à?', 'Any word on the sync work?');
    expect(second.thread).not.toBe(first.thread);
    const before = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM case_messages WHERE case_id = ${caseId}`,
    );
    const turns: { thread: string; members: string[]; notes: string[] }[] = [];
    w.box.idleTurnsAct = false;
    w.box.model = async (turn) => {
      turns.push({
        thread: turn.messages[0]?.thread ?? '',
        members: turn.messages.filter((m) => typeof m.from !== 'string').map((m) => m.text),
        notes: turn.messages.filter((m) => m.from === 'forge').map((m) => m.text),
      });
    };
    try {
      const said = await masterSays(caseId, 'The sync work lands in the next hour.');
      expect(said.status, JSON.stringify(said.body)).toBe(200);
      // the planted red: with no thread on the case_say, no hand-on is recorded and no turn starts
      await expect.poll(() => turns.length, { timeout: 15_000 }).toBe(1);
      expect(turns[0]?.members).toEqual([]);
      expect(turns[0]?.thread).toBe(second.thread);
      expect(turns[0]?.notes.join('\n')).toContain('lands in the next hour');
      // the case holds its own record, unchanged by the hand-on: the two asks and the answer
      const after = await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM case_messages WHERE case_id = ${caseId}`,
      );
      expect(after[0]?.n).toBe((before[0]?.n ?? 0) + 1);
      const posted = await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM support_actions WHERE kind = 'reply' AND thread IN (${first.thread}, ${second.thread})`,
      );
      expect(posted[0]?.n).toBe(0);
    } finally {
      w.box.idleTurnsAct = true;
    }
  });

  it('refuses an unknown thread by name and opens no case', async () => {
    await w.settleWarm();
    let out: Out = {};
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (typeof m.from === 'string' || !m.text.includes('Một câu hỏi nữa')) continue;
        out = (await act({
          action: 'keep_moving',
          thread: 'thread-nobody-wrote-in',
          do: 'nudge',
          text: 'Keep going.',
        })) as Out;
      }
    };
    await chat.say(chat.alice, 'Một câu hỏi nữa');
    await expect.poll(() => Object.keys(out).length, { timeout: 20_000 }).toBeGreaterThan(0);
    expect(JSON.stringify(out)).toContain('SUPPORT_THREAD_UNKNOWN');
  });
});

describe('ISS-1606: a master answering a room agent’s case starts a turn in the asking thread', () => {
  it('hands the answer to the asking thread with no later message of the person', async () => {
    const asked = await askedCase('Máy in nhãn có hỏng không?', 'Label printer down?');
    const turns: { event: string; thread: string; notes: string[]; members: string[] }[] = [];
    w.box.idleTurnsAct = false;
    w.box.model = async (turn) => {
      turns.push({
        event: turn.event,
        thread: turn.messages[0]?.thread ?? '',
        notes: turn.messages.filter((m) => m.from === 'forge').map((m) => m.text),
        members: turn.messages.filter((m) => typeof m.from !== 'string').map((m) => m.text),
      });
    };
    try {
      const said = await masterSays(asked.id, 'Restarted the printer service, labels print again.');
      expect(said.status, JSON.stringify(said.body)).toBe(200);
      // the planted red: before the fix nothing opens a turn, and the person has not written again
      await expect.poll(() => turns.length, { timeout: 15_000 }).toBe(1);
      expect(turns[0]?.members).toEqual([]);
      expect(turns[0]?.thread).toBe(asked.thread);
      expect(turns[0]?.notes.join('\n')).toContain('Restarted the printer service');
      expect(turns[0]?.notes.join('\n')).toContain(asked.id);
      // core posted nothing for the agent
      const posted = await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM support_actions WHERE kind = 'reply' AND thread = ${asked.thread}`,
      );
      expect(posted[0]?.n).toBe(0);
    } finally {
      w.box.idleTurnsAct = true;
    }
  });

  it('starts no second turn where the room already runs one: the answer is written into it', async () => {
    const asked = await askedCase('Còn nhãn khổ A6 không?', 'A6 labels?');
    const turnsBefore = w.box.turns.length;
    w.box.idleTurnsAct = false;
    w.box.finishTurns = false;
    const seen: string[] = [];
    w.box.model = async (turn) => {
      for (const m of turn.messages) if (m.from === 'forge') seen.push(m.text);
    };
    try {
      // a person's message starts a turn that stays running
      await chat.say(chat.alice, 'Và khổ A6?', asked.thread);
      await expect.poll(() => w.box.turns.length, { timeout: 15_000 }).toBeGreaterThan(turnsBefore);
      const started = w.box.turns.filter((t) => t.event !== 'session.send').length;
      const said = await masterSays(asked.id, 'A6 labels are in stock since Monday.');
      expect(said.status, JSON.stringify(said.body)).toBe(200);
      await expect
        .poll(() => seen.join('\n'), { timeout: 15_000 })
        .toContain('in stock since Monday');
      // written into the running turn, never a turn started beside it
      expect(w.box.turns.filter((t) => t.event !== 'session.send').length).toBe(started);
    } finally {
      w.box.finishTurns = true;
      w.box.idleTurnsAct = true;
      for (const t of w.box.turns.slice(-1))
        await w.box.finish(t.sessionId, `claude-${t.sessionId.slice(0, 8)}`).catch(() => {});
    }
  });
});

describe('ISS-1695: a case opened from a room is refused by name where it carries no asking thread', () => {
  async function tryOpen(text: string, thread: (m: { thread: string }) => string | undefined) {
    await w.settleWarm();
    let out: Out | null = null;
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (typeof m.from === 'string' || out || !m.text.includes(text)) continue;
        const at = thread(m);
        out = (await act({
          action: 'case_say',
          ...(at ? { thread: at } : {}),
          title: `Case without a thread ${text}`,
          body: 'The person asks about the printer.',
          waitOn: { role: 'master' },
        })) as Out;
      }
    };
    await chat.say(chat.alice, text);
    await expect.poll(() => out, { timeout: 20_000 }).not.toBeNull();
    await w.settleWarm();
    return JSON.stringify(out);
  }

  it('refuses a case opened with no thread, naming /thread, and opens none', async () => {
    const out = await tryOpen('Hỏi không có luồng 1', () => undefined);
    expect(out).toContain('SUPPORT_REFUSED');
    expect(out).toContain('/thread');
    const n = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM cases WHERE title = 'Case without a thread Hỏi không có luồng 1'`,
    );
    expect(n[0]?.n).toBe(0);
  });

  it('refuses a case opened from a thread nobody wrote in, and opens none', async () => {
    const out = await tryOpen('Hỏi không có luồng 2', () => 'thread-nobody-wrote-in');
    expect(out).toContain('SUPPORT_THREAD_UNKNOWN');
    const n = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM cases WHERE title = 'Case without a thread Hỏi không có luồng 2'`,
    );
    expect(n[0]?.n).toBe(0);
  });
});

describe('ISS-1717 c9 (ISS-1553): a master corrects an answer it already gave on the same case', () => {
  it('takes the second answer and starts a turn with it in the asking thread', async () => {
    const asked = await askedCase('Kho có mở thứ bảy không?', 'Warehouse open on Saturday?');
    const turns: { thread: string; notes: string }[] = [];
    w.box.idleTurnsAct = false;
    w.box.model = async (turn) => {
      turns.push({
        thread: turn.messages[0]?.thread ?? '',
        notes: turn.messages
          .filter((m) => m.from === 'forge')
          .map((m) => m.text)
          .join('\n'),
      });
    };
    try {
      const first = await masterSays(asked.id, 'The warehouse is closed on Saturday.');
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      await expect.poll(() => turns.length, { timeout: 15_000 }).toBe(1);
      await w.settleWarm();
      const fixed = await masterSays(asked.id, 'Correction: it opens 8-12 on Saturday.');
      expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
      await expect.poll(() => turns.length, { timeout: 15_000 }).toBe(2);
      expect(turns[1]?.thread).toBe(asked.thread);
      expect(turns[1]?.notes).toContain('opens 8-12 on Saturday');
    } finally {
      w.box.idleTurnsAct = true;
    }
  });
});

describe('ISS-1717 c5 (ruling 2): a linked thread chains into its case, with no store of its own', () => {
  it("reads a person's later message in the linked thread back in the case's timeline", async () => {
    const asked = await askedCase('Phiếu nhập kho bị trùng?', 'Duplicate stock receipt?');
    let read: Out | null = null;
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (typeof m.from === 'string' || read || !m.text.includes('số phiếu PN-0412')) continue;
        read = (await act({ action: 'case_read', case: asked.id })) as Out;
      }
    };
    await chat.say(chat.alice, 'Thêm nữa: số phiếu PN-0412', asked.thread);
    await expect.poll(() => read, { timeout: 20_000 }).not.toBeNull();
    const value = ((read as unknown as Out).structuredContent ?? read) as {
      threads?: { thread: string; messages: { text: string }[] }[];
    };
    const linked = value.threads?.find((t) => t.thread === asked.thread);
    expect(linked, JSON.stringify(read)).toBeTruthy();
    expect(linked?.messages.map((m) => m.text).join('\n')).toContain('PN-0412');
    expect(linked?.messages.map((m) => m.text).join('\n')).not.toContain('Phiếu nhập kho bị trùng');
    const stores = await rows<{ name: string }>(
      sql`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'case%' AND (table_name LIKE '%thread%' OR table_name LIKE '%link%' OR table_name LIKE '%graph%')`,
    );
    expect(stores).toEqual([]);
  });
});

/** What the master's pass says for this project now. */
const passLine = async () => owedLine((await composeOwed(w.box.deviceId, w.projectId)).owedNow);

const originOf = async (caseId: string) =>
  (await api(w.owner, 'GET', `/api/cases/${caseId}`)).body.origin;

const NO_ORIGIN = { none: "no member's room message is recorded for this case" };

const anHourOn = (caseId: string) =>
  rows(sql`
    WITH m AS (UPDATE case_messages SET created_at = created_at - interval '1 hour'
               WHERE case_id = ${caseId} RETURNING 1)
    UPDATE cases SET resolved_at = resolved_at - interval '1 hour' WHERE id = ${caseId}`);

describe('ISS-2391: a case keeps the room message it came from', () => {
  it('records the member’s room, thread and message, and answers them on the read', async () => {
    await w.settleWarm();
    let caseId = '';
    let thread = '';
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (typeof m.from === 'string' || caseId || !m.text.includes('Tem bị mờ')) continue;
        thread = m.thread;
        const out = (await act({
          action: 'case_say',
          thread,
          title: 'Labels print faint',
          body: 'The person says labels print faint.',
        })) as Out;
        caseId = String(((out.structuredContent ?? out) as Out).id);
      }
    };
    const message = await chat.say(chat.alice, 'Tem bị mờ quá');
    await expect.poll(() => caseId, { timeout: 20_000 }).toMatch(/^[0-9a-f-]{36}$/);
    await w.settleWarm();

    expect(await originOf(caseId)).toEqual({ rid: chat.rid, thread, message });
  });

  it('records none for a case no member’s message opened, and says so', async () => {
    const opened = await api(w.owner, 'POST', `/api/projects/${w.projectId}/cases`, {
      title: 'Printer stock',
      as: 'master',
      message: 'Count the spare printers.',
    });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    expect(opened.body.origin).toEqual(NO_ORIGIN);
    expect(await originOf(String(opened.body.id))).toEqual(NO_ORIGIN);
  });

  it('names the thread on the master’s pass while a resolved case’s asker is not told', async () => {
    const asked = await askedCase('Khi nào có máy in mới?', 'New printer date?');
    let reply = false;
    w.box.model = async (turn, act) => {
      const thread = turn.messages[0]?.thread;
      if (reply && thread === asked.thread) {
        await act({ action: 'reply', thread, text: 'Máy in mới về thứ Hai.' });
      }
    };
    const resolved = await api(w.owner, 'POST', `/api/cases/${asked.id}/messages`, {
      as: 'master',
      body: 'It arrives on Monday.',
      resolve: { outcome: 'The printer arrives on Monday.' },
    });
    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
    await w.settleWarm();
    expect(await passLine(), 'the agent’s own turn is given time first').not.toContain(asked.id);
    await anHourOn(asked.id);

    const line = await passLine();
    expect(line).toContain(`${asked.id} "New printer date?": thread ${asked.thread} of room`);
    expect(line).toContain('not told');

    reply = true;
    await chat.say(chat.alice, 'Có tin gì chưa?', asked.thread);
    await expect.poll(passLine, { timeout: 20_000 }).not.toContain(asked.id);
  });
});
