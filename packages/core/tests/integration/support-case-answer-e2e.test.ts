/**
 * ISS-1606 (REQ-120 BC-1): a master's answer to a room agent's case reaches the asking thread as a
 * turn of its own, so the person is not made to write again to hear it. `case_wait` holds at most 30 s
 * and the master-wake consumer wakes master seats only, so before this nothing started a turn there.
 * The answer is a core `message_in` in the asking thread (the one path a master's tell takes,
 * `case-events.ts:recordCaseEvent`); core posts nothing, the agent says it in its own words.
 *
 * @direct-test-of packages/core/src/support/case-answer.ts
 * @direct-test-of packages/core/src/cases/service.ts
 */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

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
