import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { readTreeShadow } from '../../src/conversations/tree-shadow.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/conversations/room-receiver.ts
// @direct-test-of packages/core/src/conversations/conversation-agent-read.ts
// @direct-test-of packages/core/src/conversations/tree-shadow.ts

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

const placed = async (externalId: string) =>
  (
    await rows<{ state: string }>(
      sql`SELECT output->'receiver'->>'state' AS state FROM support_actions WHERE external_id = ${externalId} AND kind = 'message_in'`,
    )
  )[0]?.state;

const receiverSessions = () =>
  rows<{ id: string; claude: string | null; status: string }>(
    sql`SELECT id, claude_session_id AS claude, status FROM agent_sessions
        WHERE project_id = ${w.projectId}::uuid AND metadata -> 'conversationAgent' -> 'receiver' IS NOT NULL`,
  );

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

describe('a failed first turn does not open a second receiver session for the channel', () => {
  it('leaves exactly one receiver session after a first turn that failed before reporting a CLI session and a second turn that completed', async () => {
    w.box.receiverEnd = 'failed';
    const first = await chat.say(chat.alice, 'first question');
    await expect
      .poll(async () => (await receiverSessions()).some((s) => s.status === 'failed'), {
        message: 'the first turn ends failed, with no CLI session reported',
        timeout: 30_000,
      })
      .toBe(true);
    const [failed] = await receiverSessions();
    expect(failed?.claude, 'the failed turn reported no CLI session').toBeNull();

    w.box.receiverEnd = 'completed';
    const second = await chat.say(chat.bob, 'second question');
    await expect
      .poll(() => placed(second), { message: 'the second turn places', timeout: 30_000 })
      .toBe('placed');
    expect(await placed(first)).toBeDefined();

    const sessions = await receiverSessions();
    expect(
      sessions,
      'one session for the channel, never one per turn (red before: 2)',
    ).toHaveLength(1);
    expect(sessions[0]?.id).toBe(failed?.id);
    expect(sessions[0]?.claude, 'the woken record now holds the CLI session').not.toBeNull();
  });
});

describe('the shadow count reads the sessions in use, not the sessions opened in the window (ISS-2111 c15)', () => {
  it("counts the channel's one session, opened before the window, once it takes a turn in it", async () => {
    await rows(
      sql`UPDATE agent_sessions SET created_at = now() - interval '3 days', updated_at = now() - interval '3 days',
            dispatched_at = now() - interval '3 days', started_at = now() - interval '3 days',
            last_heartbeat_at = now() - interval '3 days'
          WHERE project_id = ${w.projectId}::uuid AND metadata -> 'conversationAgent' -> 'receiver' IS NOT NULL`,
    );
    const quiet = await readTreeShadow(w.projectId, 1);
    expect(quiet.sessions.receiver, 'a session with no turn in the window is not in use').toBe(0);

    const third = await chat.say(chat.alice, 'third question');
    await expect
      .poll(() => placed(third), { message: 'the third turn places', timeout: 30_000 })
      .toBe('placed');
    const shadow = await readTreeShadow(w.projectId, 1);
    expect(
      shadow.sessions,
      'one channel, one session in use (red before: 0, counted by created_at)',
    ).toMatchObject({ receiver: 1, rooms: 1 });
  });
});
