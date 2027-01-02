import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-context.ts
// ISS-2288 c117 (FB-1551): the context read of a named thread carries its recent posts, names the thread
// read with a call that works, and lists the room asked about among its groups (Forge-Dev's
// jZG7C9PWzH3RpTFRK read its first message alone and left the room out).

vi.setConfig({ testTimeout: 180_000, hookTimeout: 400_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const REPLIES = 12;

async function recorded(id: string): Promise<string> {
  await expect
    .poll(
      async () =>
        (
          await rows(
            sql`SELECT 1 FROM support_actions WHERE kind = 'message_in' AND external_id = ${id}`,
          )
        ).length,
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  const [{ thread } = { thread: '' }] = await rows<{ thread: string }>(
    sql`SELECT thread FROM support_actions WHERE kind = 'message_in' AND external_id = ${id} LIMIT 1`,
  );
  return thread;
}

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
}, 400_000);

afterAll(() => w.stop());

describe('the context read of a named thread (ISS-2288 c117)', () => {
  it("carries the thread's newest reply, names the thread read, and lists the room asked about", async () => {
    const root = await chat.say(chat.alice, 'the export drops the size column');
    const thread = await recorded(root);
    let newest = '';
    for (let i = 0; i < REPLIES; i++)
      newest = await chat.say(chat.bob, `reply ${i}: still missing on order ${4400 + i}`, root);
    await recorded(newest);

    const context = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/context?rid=${chat.rid}&thread=${thread}`,
    );
    expect(context.status, JSON.stringify(context.body)).toBe(200);
    const recent = context.body.recent as { text: string; id?: string }[];
    expect(recent.map((l) => l.text)).toContain(
      `reply ${REPLIES - 1}: still missing on order ${4400 + REPLIES - 1}`,
    );
    expect(recent.at(-1)?.id).toBe(newest);
    const groups = context.body.groups as { rid: string }[];
    expect(groups.map((g) => g.rid)).toContain(chat.rid);

    const call = String(context.body.threadRead);
    expect(call).toBe(
      `GET /api/projects/${w.projectId}/support/master-posts/threads/${thread}?rid=${chat.rid}`,
    );
    const read = await api(w.owner, 'GET', call.slice('GET '.length));
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const posts = read.body.posts as { message: string | null }[];
    expect(posts.at(-1)?.message).toBe(newest);
  });
});
