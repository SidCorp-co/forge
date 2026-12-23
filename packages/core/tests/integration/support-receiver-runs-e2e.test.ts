import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/agent-sessions/receiver-view.ts
// @direct-test-of packages/core/src/conversations/room-receiver.ts
// @direct-test-of packages/core/src/agent-sessions/read.ts
//
// ISS-2118 (criteria 1-3): what Agents shows of a room's receiver is one row per channel, its turns
// under it, each turn's own working time (created to delivered), never the session's lifetime.

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const TURNS = 5;
const TEN_MINUTES = 10 * 60_000;

interface ReceiverRow {
  conversationId: string;
  turns: number;
  working: boolean;
  lastTurn: { at: string; workingMs: number | null } | null;
  turnLog: { at: string; workingMs: number | null }[];
}
interface SessionItem {
  id: string;
  startedAt: string | null;
  updatedAt: string;
  receiver?: ReceiverRow | null;
}

const placed = async (externalId: string) =>
  (
    await rows<{ state: string }>(
      sql`SELECT output->'receiver'->>'state' AS state FROM support_actions WHERE external_id = ${externalId} AND kind = 'message_in'`,
    )
  )[0]?.state;

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  w.box.receiverModel = async (turn, tree) => {
    for (const m of turn.place) {
      await tree(
        'place',
        { message: m.message, acts: [{ act: 'open', kind: 'question', statement: 'A matter' }] },
        undefined,
        m.thread,
      );
    }
  };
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

const sessions = async (): Promise<SessionItem[]> => {
  const out = await api(
    w.owner,
    'GET',
    `/api/agent-sessions?projectId=${w.projectId}&pageSize=100`,
  );
  expect(out.status, JSON.stringify(out.body)).toBe(200);
  return (out.body as { items: SessionItem[] }).items;
};

describe('Agents shows a room receiver as one row per channel, each turn by its working time', () => {
  it(`${TURNS} messages in one channel leave exactly 1 receiver row with ${TURNS} turns, each turn timed on its own, never the session's lifetime`, async () => {
    let rootId: string | undefined;
    for (let i = 0; i < TURNS; i += 1) {
      const id = await chat.say(
        [chat.alice, chat.bob, chat.carol][i % 3] ?? chat.bob,
        `question ${i}`,
        rootId,
      );
      rootId ??= id;
      await expect.poll(() => placed(id), { message: `turn ${i}`, timeout: 20_000 }).toBe('placed');
    }
    // the session has now lived ten minutes since its first turn: a lifetime no turn took
    await rows(
      sql`UPDATE agent_sessions SET started_at = now() - interval '10 minutes'
          WHERE metadata -> 'conversationAgent' -> 'receiver' IS NOT NULL`,
    );
    const receivers = (await sessions()).filter((s) => s.receiver);
    expect(receivers, 'one row for the channel, never one per turn').toHaveLength(1);
    const row = receivers[0] as SessionItem & { receiver: ReceiverRow };
    expect(row.receiver.turns).toBe(TURNS);
    expect(row.receiver.turnLog).toHaveLength(TURNS);
    const lifetime = new Date(row.updatedAt).getTime() - new Date(row.startedAt ?? 0).getTime();
    expect(lifetime).toBeGreaterThanOrEqual(TEN_MINUTES - 5_000);
    for (const turn of row.receiver.turnLog) {
      expect(turn.workingMs, 'a delivered turn names its own working time').not.toBeNull();
      expect(turn.workingMs as number).toBeGreaterThanOrEqual(0);
      expect(turn.workingMs as number).toBeLessThan(30_000);
    }
    expect(row.receiver.lastTurn?.workingMs).toBe(row.receiver.turnLog.at(-1)?.workingMs);
    expect(row.receiver.working).toBe(false);
  });
});
