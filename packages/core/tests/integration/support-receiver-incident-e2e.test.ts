import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/tree-act.ts
// @direct-test-of packages/core/src/support/receiver-turn.ts
// @direct-test-of packages/core/src/support/room-incident-record.ts

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

const open = (statement: string) => [{ act: 'open', kind: 'question', statement }];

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

describe('a receiver records the incident its guide teaches', () => {
  it('records "already answered" through support.tree door incident, quoting the message, and an ordinary message records none', async () => {
    const calls: Record<string, unknown>[] = [];
    const seen = { door: false, teaching: false };
    w.box.receiverModel = async (turn, tree) => {
      seen.door ||= turn.text.includes('door: "incident"');
      seen.teaching ||= /is an incident: record it in this turn/.test(turn.text);
      for (const m of turn.place) {
        await tree('place', { message: m.message, acts: open('A message') }, undefined, m.thread);
        if (/already/.test(m.text)) {
          calls.push(
            await tree(
              'incident',
              { signal: 'answer_already_given', messages: [m.message] },
              undefined,
              m.thread,
            ),
          );
        }
      }
    };
    const plain = await chat.say(chat.bob, 'is the export done?');
    await expect.poll(() => placed(plain), { timeout: 20_000 }).toBe('placed');
    const said = await chat.say(
      chat.bob,
      'The owner already settled this question this morning; do not ask him again',
    );
    await expect.poll(() => placed(said), { timeout: 20_000 }).toBe('placed');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.isError, JSON.stringify(calls[0])).toBe(false);
    expect(seen).toEqual({ door: true, teaching: true });
    const listed = await api(w.owner, 'GET', `/api/projects/${w.projectId}/support/room-incidents`);
    const incidents = listed.body.incidents as { signal: string; quotes: { text: string }[] }[];
    expect(incidents).toHaveLength(1);
    expect(incidents[0]?.signal).toBe('answer_already_given');
    expect(incidents[0]?.quotes[0]?.text).toContain('already settled this question');
  });

  it('refuses by name a message the room does not hold, recording nothing', async () => {
    let refusal = '';
    w.box.receiverModel = async (turn, tree) => {
      const m = turn.place[0];
      if (!m) return;
      await tree('place', { message: m.message, acts: open('A message') }, undefined, m.thread);
      refusal = JSON.stringify(
        await tree(
          'incident',
          { signal: 'complaint', messages: ['NoSuchChatId000'] },
          undefined,
          m.thread,
        ),
      );
    };
    const id = await chat.say(chat.bob, 'thanks');
    await expect.poll(() => placed(id), { timeout: 20_000 }).toBe('placed');
    expect(refusal).toContain('ROOM_INCIDENT_MESSAGE_UNKNOWN');
  });
});
