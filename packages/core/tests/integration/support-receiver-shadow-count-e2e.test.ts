import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/conversations/room-receiver.ts
// @direct-test-of packages/core/src/conversations/conversation-agent-read.ts
// ISS-2111 criterion 15: a channel's receiver record is woken again even when its first turn failed before the box
// reported a CLI session, so no second session opens: the shadow count reads one session for the channel.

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
