import { CONVERSATION_AGENT_MARKER } from '@forge/contracts/agent-sessions';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { markReceiverCompacted } from '../../src/agent-sessions/writes.js';
import { receiverStateOf } from '../../src/conversations/index.js';
import { getGuide } from '../../src/guides/index.js';
import {
  ASKS_MAX_BYTES,
  CHANGES_SECTIONS_MAX_BYTES,
  DECISIONS_MAX_BYTES,
  PLACE_TURN_MAX_CHARS,
  POINTS_MAX_BYTES,
  RECEIVER_GUIDE,
  TURNS_MAX_BYTES,
} from '../../src/support/receiver-turn.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import type { ReceiverTurn, TreeCall } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/receiver-turn.ts

vi.setConfig({ testTimeout: 240_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const SNAPSHOT_BOUND = POINTS_MAX_BYTES + ASKS_MAX_BYTES + DECISIONS_MAX_BYTES + TURNS_MAX_BYTES;
const FILLER = 'the customer asked about the export of the invoices and the shipping again ';
const long = (n: number, tag: string) =>
  `${tag}: ${FILLER.repeat(Math.ceil(n / FILLER.length))}`.slice(0, n);

const placed = async (externalId: string) =>
  (
    await rows<{ state: string }>(
      sql`SELECT output->'receiver'->>'state' AS state FROM support_actions WHERE external_id = ${externalId} AND kind = 'message_in'`,
    )
  )[0]?.state;

let seeded = false;
const model = async (turn: ReceiverTurn, tree: TreeCall): Promise<void> => {
  for (const m of turn.place) {
    if (seeded) {
      await tree(
        'place',
        {
          message: m.message,
          acts: [{ act: 'open', kind: 'question', statement: 'a turn matter' }],
        },
        undefined,
        m.thread,
      );
      continue;
    }
    seeded = true;
    for (let r = 1; r <= 12; r += 1) {
      const acts = Array.from({ length: 5 }, (_, i) => ({
        act: 'open',
        kind: 'question',
        statement: long(590, `seeded point ${(r - 1) * 5 + i}`),
      }));
      await tree('place', { message: m.message, revision: r, acts }, undefined, m.thread);
    }
    for (let d = 0; d < 45; d += 1) {
      const statement = long(590, `seeded decision ${d}`);
      await tree(
        'decision',
        {
          decidedBy: m.person,
          subject: `seeded subject ${d}`,
          statement,
          conditions: long(590, 'holds while'),
          evidence: [m.id],
        },
        undefined,
        m.thread,
      );
    }
    for (let a = 0; a < 30; a += 1) {
      await tree(
        'ask',
        { person: m.person, subject: `seeded ask ${a}`, statement: long(590, `seeded ask ${a}`) },
        undefined,
        m.thread,
      );
    }
  }
};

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

// a person is held to 30 messages a minute: the plant rotates its speakers
let sent = 0;
let rootId: string | undefined;
const say = async (text: string) => {
  sent += 1;
  const id = await chat.say([chat.alice, chat.bob, chat.carol][sent % 3] ?? chat.bob, text, rootId);
  rootId ??= id;
  await expect.poll(() => placed(id), { timeout: 45_000 }).toBe('placed');
};

describe('a snapshot of a real-size thread stays under its stated bound and names what it leaves out', () => {
  it('a thread whose whole state passes 90 KB comes back as a bounded snapshot after a compaction', async () => {
    for (let i = 0; i < 29; i += 1) await say(`${i} ${long(1150, 'a long question')}`);
    // the old rule put the whole listing (40 points, 40 asks, 40 decisions, the turns at 1200 each) in one snapshot
    const conversation = (
      await rows<{ id: string }>(
        sql`SELECT DISTINCT conversation_id AS id FROM support_actions WHERE conversation_id IS NOT NULL`,
      )
    )[0]?.id;
    const state = await receiverStateOf(conversation ?? '');
    const guideBody = (await getGuide(RECEIVER_GUIDE, w.projectId))?.body ?? '';
    const oldRuleBytes =
      [...state.points, ...state.openAsks, ...state.decisions].reduce(
        (n, r) => n + Buffer.byteLength(JSON.stringify(r)) + 1,
        0,
      ) +
      Buffer.byteLength(guideBody) +
      29 * 1300;
    expect(oldRuleBytes, 'the plant: the old rule would send').toBeGreaterThan(90_000);
    const before = w.box.receiverTurns.length;
    const last = w.box.receiverTurns[before - 1];
    await markReceiverCompacted(
      last?.sessionId ?? '',
      CONVERSATION_AGENT_MARKER,
      new Date().toISOString(),
    );
    await say('one more question after the compaction');
    const text = w.box.receiverTurns[w.box.receiverTurns.length - 1]?.text ?? '';
    const guide = await getGuide(RECEIVER_GUIDE, w.projectId);
    expect(text).toContain('Points of this thread, oldest touched first');
    const bound = SNAPSHOT_BOUND + Buffer.byteLength(guide?.body ?? '') + 4_000;
    expect(Buffer.byteLength(text), 'the snapshot turn').toBeLessThan(bound);
    expect(text, 'the points left out are named, with the door that reads them').toMatch(
      /\[\d+ more left out to keep this turn short \(.*\): read with support\.tree/,
    );
    expect(text, 'points past the newest 40 are counted, not dropped in silence').toMatch(
      /This thread's record is cut short: \d+ older points of this thread.* are not listed above/,
    );
  });

  it('a busy thread, several 14 KB messages arriving while a turn runs, stays bounded per turn and says why it is large', async () => {
    const before = w.box.receiverTurns.length;
    const inner = w.box.receiverModel;
    w.box.receiverModel = async (turn, tree) => {
      if (turn.place.some((m) => m.text.includes('burst 0')))
        await new Promise((r) => setTimeout(r, 3000));
      await inner?.(turn, tree);
    };
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      ids.push(
        await chat.say(
          [chat.alice, chat.bob, chat.carol][(sent + i) % 3] ?? chat.bob,
          long(14_000, `burst ${i}`),
          rootId,
        ),
      );
      await new Promise((r) => setTimeout(r, 300));
    }
    for (const id of ids) await expect.poll(() => placed(id), { timeout: 60_000 }).toBe('placed');
    const turns = w.box.receiverTurns.slice(before).map((t) => t.text);
    const batched = turns.filter((t) => (t.match(/\{"place":/g) ?? []).length >= 2);
    expect(batched.length, 'a turn that placed several messages at once').toBeGreaterThan(0);
    for (const text of turns) {
      const place = text.slice(text.indexOf('Place now (thread'));
      expect(place.length, 'the Place now section of one turn').toBeLessThan(
        PLACE_TURN_MAX_CHARS + 8_000,
      );
    }
    for (const text of turns.filter((t) => t.includes('carries only what changed'))) {
      const outside = text.slice(0, text.indexOf('Place now (thread'));
      expect(Buffer.byteLength(outside), 'a changes-only turn outside its messages').toBeLessThan(
        CHANGES_SECTIONS_MAX_BYTES + 6_000,
      );
    }
    for (const text of batched) {
      expect(text, 'a message cut to its share names the call that returns it whole').toMatch(
        /\[clipped: \d+ of \d+ characters; the whole message is at support\.tree/,
      );
      expect(text, 'a turn that grew past its changes says why').toContain(
        'is larger than a changes-only turn usually is',
      );
    }
  });
});
