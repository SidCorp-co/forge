import { CONVERSATION_AGENT_MARKER } from '@forge/contracts/agent-sessions';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { markReceiverCompacted } from '../../src/agent-sessions/writes.js';
import { SNAPSHOT_EVERY_TURNS } from '../../src/conversations/room-receiver.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import type { ReceiverTurn, TreeCall } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/receiver-turn.ts
// @direct-test-of packages/core/src/conversations/room-receiver.ts
// @direct-test-of packages/core/src/conversations/receiver-reads.ts
// @direct-test-of packages/core/src/agent-sessions/live-routes.ts

vi.setConfig({ testTimeout: 240_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const GUIDE = '## The room receiver: place every message of the channel';
const POINTS_TITLE = 'Points of this thread, oldest touched first';
const DECISIONS_TITLE = 'Decisions that stand';
const HISTORY_TITLE = 'Earlier turns of the thread';
const CHANGES_LINE = 'This turn carries only what changed since your last turn';
const LANGUAGE = '## Content language';
const TURNS = 30;
const POINTS = 60;
const DECISIONS = 20;
// Measured: a changes-only turn ~1.8 KB, a snapshot of this tree ~18 KB (a real 90 KB tree scales the snapshot, never the turn).
const SNAPSHOT_MAX_BYTES = 40_000;
const CHANGES_TURN_MAX_BYTES = 4_000;
const SEED_ECHO_MAX_BYTES = 24_000;
const SESSION_MAX_BYTES =
  2 * SNAPSHOT_MAX_BYTES + SEED_ECHO_MAX_BYTES + TURNS * CHANGES_TURN_MAX_BYTES;

const placed = async (externalId: string) =>
  (
    await rows<{ state: string }>(
      sql`SELECT output->'receiver'->>'state' AS state FROM support_actions WHERE external_id = ${externalId} AND kind = 'message_in'`,
    )
  )[0]?.state;

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  w.box.receiverModel = model;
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

const open = (statement: string) => [{ act: 'open', kind: 'question', statement }];
const longWords =
  'the customer asked about the export of the invoices and the shipping of the order again';

let seeded = false;
const model = async (turn: ReceiverTurn, tree: TreeCall): Promise<void> => {
  for (const m of turn.place) {
    if (!seeded) {
      seeded = true;
      for (let r = 1; r <= POINTS / 5; r += 1) {
        await tree(
          'place',
          {
            message: m.message,
            revision: r,
            acts: Array.from({ length: 5 }, (_, i) => ({
              act: 'open',
              kind: 'question',
              statement: `seeded point ${(r - 1) * 5 + i}: ${longWords}`,
            })),
          },
          undefined,
          m.thread,
        );
      }
      for (let d = 0; d < DECISIONS; d += 1) {
        await tree(
          'decision',
          {
            decidedBy: m.person,
            subject: `seeded subject ${d}`,
            statement: `seeded decision ${d}: ${longWords}`,
            evidence: [m.id],
          },
          undefined,
          m.thread,
        );
      }
    } else {
      await tree('place', { message: m.message, acts: open('a turn matter') }, undefined, m.thread);
    }
  }
};

let rootId: string | undefined;
const say = async (i: number) => {
  const who = [chat.alice, chat.bob, chat.carol][i % 3] ?? chat.bob;
  const id = await chat.say(who, `question ${i}`, rootId);
  rootId ??= id;
  await expect.poll(() => placed(id), { message: `turn ${i}`, timeout: 20_000 }).toBe('placed');
};

const repeated = (text: string): string[] =>
  [
    POINTS_TITLE,
    DECISIONS_TITLE,
    HISTORY_TITLE,
    'seeded point 59:',
    'seeded decision 19:',
    GUIDE,
    LANGUAGE,
  ].filter((marker) => text.includes(marker));

describe('a receiver turn after the first carries only what changed', () => {
  it(`a ${TURNS}-turn session over a thread of ${POINTS} points and ${DECISIONS} decisions repeats no tree or history text between snapshots`, async () => {
    const before = w.box.receiverTurns.length;
    for (let i = 0; i < TURNS; i += 1) await say(i);
    const turns = w.box.receiverTurns.slice(before).map((t) => t.text);
    expect(turns.length).toBeGreaterThanOrEqual(TURNS);
    const first = turns[0] ?? '';
    for (const marker of [POINTS_TITLE, DECISIONS_TITLE, HISTORY_TITLE, GUIDE, LANGUAGE]) {
      expect(first, 'the first turn carries the snapshot, the guide and the language').toContain(
        marker,
      );
    }
    const session = w.box.receiverTurns[before]?.sessionId ?? '';
    const [told] = await rows<{ told: { contentLanguage?: string; context?: string } | null }>(
      sql`SELECT metadata->'contentLanguage' AS told FROM agent_sessions WHERE id = ${session}::uuid`,
    );
    expect(told?.told, 'the receiver session records the language it was told').toMatchObject({
      contentLanguage: 'en',
      context: 'artifact',
    });
    expect(first).not.toContain(CHANGES_LINE);
    const snapshotTurns = new Set([0, SNAPSHOT_EVERY_TURNS]);
    // turn 2 hands back what the receiver wrote in turn 1 (the whole seeded tree): changed since, so listed once
    const seedEcho = 1;
    turns.forEach((text, i) => {
      if (snapshotTurns.has(i)) return;
      if (i !== seedEcho) expect(repeated(text), `turn ${i + 1} repeats`).toEqual([]);
      expect(text, `turn ${i + 1} says it carries changes only`).toContain(CHANGES_LINE);
      expect(text, `turn ${i + 1} says where to read the tree`).toContain('"branch"');
      if (i !== seedEcho) {
        expect(Buffer.byteLength(text), `turn ${i + 1} bytes`).toBeLessThan(CHANGES_TURN_MAX_BYTES);
      }
    });
    expect(turns[SNAPSHOT_EVERY_TURNS], 'the count bound brings the snapshot back').toContain(
      POINTS_TITLE,
    );
    expect(turns[SNAPSHOT_EVERY_TURNS], 'without the guide').not.toContain(GUIDE);
    for (const i of snapshotTurns) {
      expect(Buffer.byteLength(turns[i] ?? '')).toBeLessThan(SNAPSHOT_MAX_BYTES);
    }
    const total = turns.reduce((n, t) => n + Buffer.byteLength(t), 0);
    expect(total, `total prompt bytes of ${TURNS} turns`).toBeLessThan(SESSION_MAX_BYTES);
  });

  it('a turn right after a reported compaction carries the snapshot and the guide again', async () => {
    const before = w.box.receiverTurns.length;
    const last = w.box.receiverTurns[before - 1];
    expect(last).toBeDefined();
    await markReceiverCompacted(
      last?.sessionId ?? '',
      CONVERSATION_AGENT_MARKER,
      new Date().toISOString(),
    );
    await say(TURNS);
    const after = w.box.receiverTurns.slice(before);
    const text = after[0]?.text ?? '';
    expect(text).toContain(POINTS_TITLE);
    expect(text).toContain('seeded point 59:');
    expect(text).toContain(GUIDE);
    expect(text).not.toContain(CHANGES_LINE);
    await say(TURNS + 1);
    const next = w.box.receiverTurns[w.box.receiverTurns.length - 1]?.text ?? '';
    expect(next, 'and the turn after it is changes-only again').toContain(CHANGES_LINE);
    expect(repeated(next)).toEqual([]);
  });
});
