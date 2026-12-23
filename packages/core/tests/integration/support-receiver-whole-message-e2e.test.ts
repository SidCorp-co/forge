import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import type { ReceiverTurn, TreeCall } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/receiver-turn.ts
// @direct-test-of packages/core/src/conversations/tree-read.ts

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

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

const pem = (bytes: number) =>
  `-----BEGIN PRIVATE KEY-----\n${randomBytes(bytes)
    .toString('base64')
    .replace(/(.{64})/g, '$1\n')}\n-----END PRIVATE KEY-----`;

describe('a message a person gives in chat reaches the receiver whole, or with the call that returns it whole', () => {
  it('a 4 KB PEM key is in the turn intact', async () => {
    const key = pem(3000);
    expect(key.length).toBeGreaterThan(3500);
    const before = w.box.receiverTurns.length;
    w.box.receiverModel = async (turn: ReceiverTurn, tree: TreeCall) => {
      for (const m of turn.place) {
        await tree(
          'place',
          {
            message: m.message,
            acts: [{ act: 'open', kind: 'question', statement: 'The member gives a key' }],
          },
          undefined,
          m.thread,
        );
      }
    };
    const id = await chat.say(chat.alice, key);
    await expect.poll(() => placed(id), { timeout: 20_000 }).toBe('placed');
    const text = w.box.receiverTurns
      .slice(before)
      .map((t) => t.text)
      .join('\n');
    expect(text, 'the whole key, no cut').toContain(key);
    expect(text).not.toContain('[clipped:');
  });

  it('a message over the bound is cut with a pointer, and the call it names returns the whole text', async () => {
    const huge = pem(18_000);
    const before = w.box.receiverTurns.length;
    let whole: unknown;
    w.box.receiverModel = async (turn: ReceiverTurn, tree: TreeCall) => {
      for (const m of turn.place) {
        const pointer = /support\.tree (\{[^\n]*?\}\}), read message\.content/.exec(turn.text);
        expect(pointer, 'the turn names the door call').not.toBeNull();
        const call = JSON.parse(String(pointer?.[1])) as {
          thread: string;
          door: string;
          payload: Record<string, unknown>;
        };
        const got = await tree(call.door, call.payload, undefined, call.thread);
        whole = (got as { message?: { content?: string } }).message?.content ?? JSON.stringify(got);
        await tree(
          'place',
          {
            message: m.message,
            acts: [{ act: 'open', kind: 'question', statement: 'The member gives a big file' }],
          },
          undefined,
          m.thread,
        );
      }
    };
    const id = await chat.say(chat.alice, huge);
    await expect.poll(() => placed(id), { timeout: 20_000 }).toBe('placed');
    const text = w.box.receiverTurns
      .slice(before)
      .map((t) => t.text)
      .join('\n');
    expect(text).toMatch(/\[clipped: 16000 of \d+ characters; the whole message is at /);
    expect(String(whole), 'the named call returns the whole message').toContain(huge);
  });
});
