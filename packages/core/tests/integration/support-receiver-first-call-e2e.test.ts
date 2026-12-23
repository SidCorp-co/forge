import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import type { ReceiverTurn, TreeCall } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/tree-message-ref.ts
// @direct-test-of packages/core/src/support/tree-act.ts
// @direct-test-of packages/core/src/support/receiver-turn.ts
// @direct-test-of packages/core/src/conversations/room-receiver.ts
// @direct-test-of packages/core/src/support/thread-conversation.ts

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const GUIDE = '## The room receiver: place every message of the channel';
const TURNS = 30;

const placed = async (externalId: string) =>
  (
    await rows<{ state: string }>(
      sql`SELECT output->'receiver'->>'state' AS state FROM support_actions WHERE external_id = ${externalId} AND kind = 'message_in'`,
    )
  )[0]?.state;

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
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

describe('the place door takes the chat message id the turn hands', () => {
  it('places on the first call when the receiver passes the chat id, and refuses an id it cannot resolve by name', async () => {
    const calls: Record<string, unknown>[] = [];
    w.box.receiverModel = async (turn: ReceiverTurn, tree: TreeCall) => {
      for (const m of turn.place) {
        calls.push(
          await tree(
            'place',
            { message: m.message, acts: open('A question') },
            undefined,
            m.thread,
          ),
        );
      }
      calls.push(
        await tree(
          'place',
          { message: 'NoSuchChatId000', acts: open('x') },
          undefined,
          turn.thread,
        ),
      );
    };
    const id = await chat.say(chat.bob, 'is the export done?');
    await expect.poll(() => placed(id), { timeout: 20_000 }).toBe('placed');
    expect(calls[0]?.isError, JSON.stringify(calls[0])).toBe(false);
    expect(JSON.stringify(calls[1])).toContain('SUPPORT_REFUSED');
    expect(JSON.stringify(calls[1])).toContain('NoSuchChatId000');
  });

  it('refuses a chat id that names two messages of the thread, naming it', async () => {
    let refusal = '';
    w.box.receiverModel = async (turn, tree) => {
      const m = turn.place[0];
      if (!m) return;
      await rows(
        sql`INSERT INTO conversation_messages (conversation_id, role, content, external_id, seq)
            SELECT conversation_id, 'assistant', content, external_id, (SELECT max(seq) + 1 FROM conversation_messages WHERE conversation_id = c.conversation_id)
            FROM conversation_messages c WHERE c.id = ${m.id}::uuid RETURNING id`,
      );
      refusal = JSON.stringify(
        await tree('place', { message: m.message, acts: open('twice') }, undefined, m.thread),
      );
      await tree(
        'place',
        { message: m.id, acts: open('by the transcript id') },
        undefined,
        m.thread,
      );
    };
    const id = await chat.say(chat.bob, 'which one do you mean?');
    await expect.poll(() => placed(id), { timeout: 20_000 }).toBe('placed');
    expect(refusal).toContain('SUPPORT_REFUSED');
    expect(refusal).toContain('more than one message');
  });
});

describe('a thread opened by core first is placed in its own conversation (ISS-2039)', () => {
  it('places a message of a thread whose oldest action is the project-thread opening on the room top-level conversation', async () => {
    const [room] = await rows<{ id: string; project_id: string }>(
      sql`SELECT id, project_id FROM support_rooms WHERE rid = ${chat.rid} LIMIT 1`,
    );
    const [top] = await rows<{ id: string }>(
      sql`INSERT INTO conversations (adapter, external_id, shape, title)
          VALUES ('rocketchat', ${`ns ${chat.rid} top`}, 'group', 'top') RETURNING id`,
    );
    const thread = 'ProjectThread2039';
    // `postForTopLevel` hands the opening line's record the top-level conversation: the first
    // action of the thread names a conversation no member message of it is in
    await rows(
      sql`INSERT INTO support_actions (room_id, project_id, conversation_id, thread, kind, actor_kind, tool, created_at)
          VALUES (${room?.id}::uuid, ${room?.project_id}::uuid, ${top?.id}::uuid, ${thread}, 'operation', 'core', 'project_thread', now() - interval '2 days')`,
    );
    let call: Record<string, unknown> | undefined;
    w.box.receiverModel = async (turn, tree) => {
      for (const m of turn.place) {
        call = await tree(
          'place',
          { message: m.id, acts: open('A question') },
          undefined,
          m.thread,
        );
      }
    };
    const id = await chat.say(chat.bob, 'is it done?', thread);
    await expect.poll(() => placed(id), { timeout: 20_000 }).toBe('placed');
    expect(call?.isError, JSON.stringify(call)).toBe(false);
  });
});

describe('the guide is sent once per session', () => {
  it(`a ${TURNS}-turn session builds the guide text once, and every turn says what a held decision means`, async () => {
    w.box.receiverModel = async (turn, tree) => {
      for (const m of turn.place) {
        await tree('place', { message: m.message, acts: open('Turn matter') }, undefined, m.thread);
      }
    };
    const before = w.box.receiverTurns.length;
    for (let i = 0; i < TURNS; i += 1) {
      const id = await chat.say(
        [chat.alice, chat.bob, chat.carol][i % 3] ?? chat.bob,
        `question ${i}`,
      );
      await expect.poll(() => placed(id), { message: `turn ${i}`, timeout: 20_000 }).toBe('placed');
    }
    const turns = w.box.receiverTurns.slice(before);
    expect(turns.length).toBeGreaterThanOrEqual(TURNS);
    expect(turns.filter((t) => t.text.includes(GUIDE))).toHaveLength(0);
    expect(turns.every((t) => t.text.includes('TREE_DECISION_HOLDS'))).toBe(true);
    expect(turns.every((t) => t.text.includes('"place"'))).toBe(true);
  });

  it('a session’s first turn carries the guide, its held-decision line before it', async () => {
    const all = w.box.receiverTurns;
    const first = all.find((t) => t.text.includes(GUIDE));
    expect(first, 'the first turn of the session carries the guide').toBeDefined();
    expect(all.filter((t) => t.text.includes(GUIDE))).toHaveLength(1);
    const text = first?.text ?? '';
    expect(text.indexOf('TREE_DECISION_HOLDS')).toBeLessThan(text.indexOf(GUIDE));
  });
});
