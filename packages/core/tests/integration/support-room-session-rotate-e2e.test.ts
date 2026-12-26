// @direct-test-of packages/core/src/support/room-session.ts
// @direct-test-of packages/core/src/support/session-turns.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { channelOfRoom } from '../../src/support/channel.js';
import { addRule } from '../../src/support/channel-notebook-store.js';
import { ROTATE_AFTER_TURNS, rotationDue } from '../../src/support/room-session.js';
import { roomById } from '../../src/support/store.js';
import { SupportWorld } from '../helpers/support-world.js';

// ISS-2288 c2 (ISS-1834 c6): a room's session rotates once a day old or past its turn bound, and the
// new session is briefed with the channel record, so the notebook carries across the rotation.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let roomId = '';

beforeAll(async () => {
  await w.start();
  await w.bind();
  const [room] = await w.rooms();
  roomId = String(room?.id);
}, 120_000);

afterAll(() => w.stop());

const sessionOfRoom = async () => String((await w.rooms())[0]?.sessionId);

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

describe('ISS-2288 c2: a room session rotates daily or past a size bound', () => {
  it('reads a session due by age or by turns, and never cuts a running one', () => {
    const now = new Date('2026-12-26T12:00:00Z');
    const fresh = { status: 'idle' as const, createdAt: new Date('2026-12-26T02:00:00Z') };
    const old = { status: 'idle' as const, createdAt: new Date('2026-12-25T11:59:00Z') };
    expect(rotationDue(fresh, 3, now)).toBeNull();
    expect(rotationDue(old, 3, now)).toBe('day');
    expect(rotationDue(fresh, ROTATE_AFTER_TURNS, now)).toBe('size');
    expect(rotationDue({ ...old, status: 'running' }, ROTATE_AFTER_TURNS, now)).toBeNull();
  });

  it('hands the next turn to a new session once the old one is a day old, briefed with the notebook', async () => {
    replyWith('Here.');
    await w.chat.say(w.chat.alice, 'Anyone there?');
    await w.untilLines((ls) => ls.some((l) => l.text === 'Here.'));
    await w.box.endRunning();
    const first = await sessionOfRoom();
    const room = await roomById(roomId);
    if (!room) throw new Error('no room');
    const channel = await channelOfRoom(room);
    await addRule({
      channelId: channel.id,
      kind: 'wait',
      recheck: 'tomorrow noon',
      text: 'Bob owes the export file for the monthly report.',
      author: 'bob',
      messageId: 'rotate-wait-1',
      thread: 'rotate-wait-1',
    });
    await db.execute(
      sql`UPDATE agent_sessions SET created_at = now() - interval '25 hours' WHERE id = ${first}`,
    );
    const before = w.box.turns.length;
    replyWith('Still here.');
    await w.chat.say(w.chat.alice, 'Is the report ready?');
    await w.untilLines((ls) => ls.some((l) => l.text === 'Still here.'));
    const next = await sessionOfRoom();
    expect(next).not.toBe(first);
    const opening = w.box.turns.slice(before).find((t) => t.sessionId === next);
    expect(opening?.text).toContain('Bob owes the export file for the monthly report.');
  });
});
