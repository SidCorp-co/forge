/**
 * ISS-1609 (REQ-120): a master's answer given before ISS-1606 went live never reached its asking
 * thread. The sweep hands each such case's answer to that thread's agent once, by the hand-over a live
 * answer takes, and leaves alone a case whose agent already took a turn, and one not last moved by a master.
 *
 * @direct-test-of packages/core/src/support/case-answer-sweep.ts
 */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { sweepStrandedAnswers } from '../../src/support/case-answer-sweep.js';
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
        body: 'The person asks about the label printer.',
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

/**
 * The world before ISS-1606: the answer is in the log, with no event emitted. `waiting` leaves the case
 * waiting on the agent; `open` is where a master's `say` to a waiting agent really leaves it.
 */
async function strandAnswer(
  caseId: string,
  author: 'master' | 'room_agent',
  body: string,
  as: { move?: 'say' | 'wait'; leaves?: 'waiting' | 'open' | 'waiting_owner' } = {},
) {
  const move = as.move ?? 'say';
  const leaves = as.leaves ?? 'waiting';
  await rows(sql`
    WITH c AS (SELECT project_id, last_seq + 1 AS n FROM cases WHERE id = ${caseId}),
    m AS (INSERT INTO case_messages (case_id, seq, author_role, author_project_id, move, body)
          SELECT ${caseId}, c.n, ${author}, c.project_id, ${move}, ${body} FROM c RETURNING 1)
    UPDATE cases SET last_seq = last_seq + 1,
      state = CASE WHEN ${leaves} = 'open' THEN 'open' ELSE 'waiting' END,
      waiting_on_role = CASE ${leaves} WHEN 'open' THEN NULL WHEN 'waiting_owner' THEN 'owner' ELSE 'room_agent' END,
      waiting_on_project_id = CASE WHEN ${leaves} = 'open' THEN NULL ELSE project_id END
    WHERE id = ${caseId}`);
}

function listen() {
  const notes: string[] = [];
  w.box.idleTurnsAct = false;
  w.box.model = async (turn) => {
    for (const m of turn.messages) if (m.from === 'forge') notes.push(m.text);
  };
  return notes;
}

describe('ISS-1609: stranded case answers are handed on once', () => {
  it('(a) wakes the asking thread with the answer, and (b) a second sweep wakes nothing', async () => {
    const asked = await askedCase('Máy in nhãn có hỏng không?', 'Label printer down?');
    await strandAnswer(asked.id, 'master', 'Printer service restarted, labels print again.');
    const notes = listen();
    try {
      expect(await sweepStrandedAnswers()).toBe(1);
      await expect
        .poll(() => notes.join('\n'), { timeout: 15_000 })
        .toContain('labels print again');
      expect(await sweepStrandedAnswers()).toBe(0);
      const handed = await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM support_actions WHERE tool = 'case_answered' AND thread = ${asked.thread}`,
      );
      expect(handed[0]?.n).toBe(1);
      // core posted nothing for the agent
      const posted = await rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM support_actions WHERE kind = 'reply' AND thread = ${asked.thread}`,
      );
      expect(posted[0]?.n).toBe(0);
    } finally {
      w.box.idleTurnsAct = true;
    }
  });

  it('(c) leaves a case alone whose agent said in it after the answer', async () => {
    const asked = await askedCase('Còn nhãn A6 không?', 'A6 labels?');
    await strandAnswer(asked.id, 'master', 'A6 labels are in stock.');
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, conversation_id, thread, kind, actor_kind, tool, output, created_at)
      SELECT room_id, project_id, conversation_id, thread, 'operation', 'session', 'case_say', output, now() + interval '1 second'
      FROM support_actions WHERE tool = 'case_say' AND output ->> 'case' = ${asked.id} LIMIT 1`);
    const notes = listen();
    try {
      expect(await sweepStrandedAnswers()).toBe(0);
      expect(notes.join('\n')).not.toContain('A6 labels are in stock');
    } finally {
      w.box.idleTurnsAct = true;
    }
  });

  it('(d) leaves a case alone whose last move is not a master’s', async () => {
    const asked = await askedCase('Có nhãn A5 không?', 'A5 labels?');
    await strandAnswer(asked.id, 'room_agent', 'Still checking A5 stock.');
    const notes = listen();
    try {
      expect(await sweepStrandedAnswers()).toBe(0);
      expect(notes.join('\n')).not.toContain('Still checking A5');
    } finally {
      w.box.idleTurnsAct = true;
    }
  });

  it('(e) hands on a master say that left the case open, waiting on no one', async () => {
    const asked = await askedCase('Nhãn A4 còn không?', 'A4 labels?');
    await strandAnswer(asked.id, 'master', 'A4 labels are back in stock.', { leaves: 'open' });
    const notes = listen();
    try {
      expect(await sweepStrandedAnswers()).toBe(1);
      await expect
        .poll(() => notes.join('\n'), { timeout: 15_000 })
        .toContain('A4 labels are back');
    } finally {
      w.box.idleTurnsAct = true;
    }
  });

  it('(f) hands on a master wait that asks the agent for something', async () => {
    const asked = await askedCase('Máy quét lỗi à?', 'Scanner broken?');
    await strandAnswer(asked.id, 'master', 'Ask them which scanner model it is.', {
      move: 'wait',
    });
    const notes = listen();
    try {
      expect(await sweepStrandedAnswers()).toBe(1);
      await expect.poll(() => notes.join('\n'), { timeout: 15_000 }).toContain('which scanner');
    } finally {
      w.box.idleTurnsAct = true;
    }
  });

  it('(g) is not stopped by an unrelated session act in the thread after the answer', async () => {
    const asked = await askedCase('Giấy in hết chưa?', 'Paper out?');
    await strandAnswer(asked.id, 'master', 'Paper was refilled this morning.');
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, conversation_id, thread, kind, actor_kind, tool, created_at)
      SELECT room_id, project_id, conversation_id, thread, 'operation', 'session', 'read_item', now() + interval '1 second'
      FROM support_actions WHERE tool = 'case_say' AND output ->> 'case' = ${asked.id} LIMIT 1`);
    const notes = listen();
    try {
      expect(await sweepStrandedAnswers()).toBe(1);
      await expect
        .poll(() => notes.join('\n'), { timeout: 15_000 })
        .toContain('Paper was refilled');
    } finally {
      w.box.idleTurnsAct = true;
    }
  });

  it('(h) leaves alone a case whose master move waits on the owner, not on the agent', async () => {
    const asked = await askedCase('Nhãn A3 có không?', 'A3 labels?');
    await strandAnswer(asked.id, 'master', 'Owner decides on A3 supply.', {
      move: 'wait',
      leaves: 'waiting_owner',
    });
    const notes = listen();
    try {
      expect(await sweepStrandedAnswers()).toBe(0);
      expect(notes.join('\n')).not.toContain('Owner decides on A3');
    } finally {
      w.box.idleTurnsAct = true;
    }
  });

  it('(i) wakes a case whose thread saw a later session reply about another case', async () => {
    const asked = await askedCase('Nhãn A2 còn không?', 'A2 labels?');
    await strandAnswer(asked.id, 'master', 'A2 labels shipped today.');
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, conversation_id, thread, kind, actor_kind, input, created_at)
      SELECT room_id, project_id, conversation_id, thread, 'reply', 'session', '{"text":"about another case"}'::jsonb, now() + interval '1 second'
      FROM support_actions WHERE tool = 'case_say' AND output ->> 'case' = ${asked.id} LIMIT 1`);
    const notes = listen();
    try {
      expect(await sweepStrandedAnswers()).toBe(1);
      await expect.poll(() => notes.join('\n'), { timeout: 15_000 }).toContain('A2 labels shipped');
    } finally {
      w.box.idleTurnsAct = true;
    }
  });
});
