import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-thread-read.ts
// @direct-test-of packages/core/src/support/master-voice-push.ts
//
// ISS-2041 (REQ-143 BC-10): a bound Rocket.Chat room is answered by its project's master, not by a receiver
// session, so the tree shadow report read nothing for it. The master's thread read now hands the ids the
// tree's place door takes, and what it places there is what the shadow report counts.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let thread = '';

type Read = {
  treeDoor?: string;
  posts: {
    by: string;
    text: string;
    tree?: { conversation: string; message: string; placed: boolean };
  }[];
};
const read = async () =>
  (
    await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/master-posts/threads/${thread}?rid=${chat.rid}`,
    )
  ).body as Read;

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  await w.bind();
}, 120_000);

afterAll(() => w.stop());

describe('a voiced room reaches the tree through its master', () => {
  it("hands the member message's transcript id, unplaced, and names the door", async () => {
    thread = await chat.say(chat.bob, 'Đơn 123 chưa thấy hàng.');
    const [row] = await rows<{ slug: string }>(
      sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
    );
    const saved = await w.retarget({ masterVoice: { projects: [String(row?.slug)] } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    await settleOutbox();
    const before = await read();
    const mine = before.posts.find((p) => p.by === 'member');
    expect(mine?.tree).toMatchObject({ placed: false });
    expect(before.treeDoor).toContain('/tree/place');
  });

  it('places it through the door, and the read and the shadow report show it', async () => {
    const tree = (await read()).posts.find((p) => p.by === 'member')?.tree;
    if (!tree) throw new Error('no tree ids');
    const placed = await api(
      w.owner,
      'POST',
      `/api/conversations/${tree.conversation}/tree/place`,
      {
        message: tree.message,
        acts: [
          { act: 'open', kind: 'question', statement: 'The customer has not received order 123' },
        ],
      },
    );
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    expect((await read()).posts.find((p) => p.by === 'member')?.tree?.placed).toBe(true);
    const shadow = await api(
      w.owner,
      'GET',
      `/api/conversations/tree-shadow?project=${w.projectId}`,
    );
    expect(shadow.status, JSON.stringify(shadow.body)).toBe(200);
    expect((shadow.body as { placements: { total: number } }).placements.total).toBe(1);
  });
});
