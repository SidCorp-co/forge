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
// ISS-2118 criteria 1-3: one row per channel, each turn timed created to delivered, never the lifetime.

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const TURNS = 5;
const TEN_MINUTES = 10 * 60_000;

interface ReceiverRow {
  conversationId: string;
  turns: number;
  earlier: number;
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

  it('folds the sessions that began before one channel had a single receiver under its one row, and counts their turns from their transcripts (criterion 2, live-judged at 92 rows)', async () => {
    // the channel's two earlier sessions as the judge found them: no turn log, a turn count that restarted at a snapshot
    const legacy = async (day: number, turns: number) => {
      const [made] = await rows<{ id: string }>(
        sql`INSERT INTO agent_sessions (project_id, pipeline_run_id, user_id, device_id, title, status, kind, metadata, created_at, updated_at)
            SELECT project_id, pipeline_run_id, user_id, device_id, title, 'completed', kind,
                   jsonb_set(jsonb_set(metadata, '{conversationAgent,receiver,log}', '[]'), '{conversationAgent,receiver,sent,turns}', '3'),
                   created_at - make_interval(days => ${day}), updated_at - make_interval(days => ${day})
            FROM agent_sessions WHERE metadata -> 'conversationAgent' -> 'receiver' IS NOT NULL ORDER BY created_at DESC LIMIT 1 RETURNING id`,
      );
      await rows(
        sql`INSERT INTO agent_session_turns (agent_session_id, turn_index, role, content)
            SELECT ${made?.id}::uuid, g, 'user', '{}'::jsonb FROM generate_series(1, ${turns}) g RETURNING id`,
      );
      return String(made?.id);
    };
    const oldest = await legacy(2, 29);
    await legacy(1, 13);
    const receivers = (await sessions()).filter((s) => s.receiver);
    expect(receivers, 'the channel is one row however many sessions it has had').toHaveLength(1);
    expect(receivers[0]?.id).not.toBe(oldest);
    expect(receivers[0]?.receiver?.earlier).toBe(2);
    expect(receivers[0]?.receiver?.turns).toBeGreaterThanOrEqual(42);
    const folded = await api(w.owner, 'GET', `/api/agent-sessions/${oldest}`);
    expect(folded.status, 'a folded session stays readable by its id').toBe(200);
  });
  it('shows the receiver session that worked last for the room, not the one created last in another thread conversation (criterion 1-2, judged live at 1137)', async () => {
    const [live] = await rows<{ id: string }>(
      sql`SELECT id FROM agent_sessions WHERE metadata -> 'conversationAgent' -> 'receiver' IS NOT NULL AND status <> 'failed' ORDER BY updated_at DESC, id LIMIT 1`,
    );
    // the stale row of the judge's list: another thread's conversation, created after the live one, failed long ago
    const [stale] = await rows<{ id: string }>(
      sql`INSERT INTO agent_sessions (project_id, pipeline_run_id, user_id, device_id, title, status, kind, metadata, created_at, updated_at)
          SELECT project_id, pipeline_run_id, user_id, device_id, title, 'failed', kind,
                 jsonb_set(jsonb_set(metadata, '{conversationAgent,conversationId}', to_jsonb(gen_random_uuid()::text)), '{conversationAgent,receiver,log}', '[]'),
                 now() + interval '1 hour', updated_at - interval '3 days'
          FROM agent_sessions WHERE id = ${live?.id}::uuid RETURNING id`,
    );
    const receivers = (await sessions()).filter((s) => s.receiver);
    expect(receivers, 'one row for the room however many thread conversations it had').toHaveLength(
      1,
    );
    expect(receivers[0]?.id, 'the session that worked last stands for the room').toBe(live?.id);
    expect(receivers[0]?.receiver?.earlier).toBeGreaterThanOrEqual(3);
    expect(receivers[0]?.receiver?.turnLog.length).toBeGreaterThan(0);
    const failed = await api(
      w.owner,
      'GET',
      `/api/agent-sessions?projectId=${w.projectId}&pageSize=100&status=failed`,
    );
    expect(
      (failed.body as { items: SessionItem[] }).items.map((i) => i.id),
      'a status filter still shows the matching row',
    ).toContain(stale?.id);
  });
});
