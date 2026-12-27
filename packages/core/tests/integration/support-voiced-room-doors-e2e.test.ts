import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/room-agent-seat.ts
// @direct-test-of packages/core/src/cases/seat-absence.ts
// @direct-test-of packages/core/src/support/post-content.ts

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const post = (body: unknown) =>
  api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, body);

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({ rids: [chat.rid], masterVoice: { projects: [slug], readers: 'users' } });
}, 120_000);

afterAll(() => w.stop());

let roomSeen: Promise<void> | null = null;
async function seedRoom(): Promise<void> {
  await chat.say(chat.bob, 'Who grants the SSO access today?');
  for (let tries = 0; tries < 150; tries++) {
    const [seen] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_actions WHERE kind = 'message_in' AND project_id = ${w.projectId}::uuid`,
    );
    if ((seen?.n ?? 0) > 0) break;
    await new Promise((r) => setTimeout(r, 100));
  }
}
const roomHeard = () => {
  roomSeen ??= seedRoom();
  return roomSeen;
};

describe('FB-1531: a case waits on no room agent where the master voices every room', () => {
  it('refuses the room_agent wait, at the opening and in a later say, naming the seats that can take it', async () => {
    await roomHeard();
    const open = (waitOn?: { role: string }) =>
      api(w.owner, 'POST', `/api/projects/${w.projectId}/cases`, {
        title: 'Access for ISS-35',
        as: 'master',
        message: 'Who grants the SSO access?',
        seats: [{ role: 'room_agent' }],
        ...(waitOn ? { waitOn } : {}),
      });
    const refused = await open({ role: 'room_agent' });
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect((refused.body as { code: string }).code).toBe('CASE_WAIT_TARGET_INVALID');
    expect(JSON.stringify(refused.body)).toContain('owed by nobody');
    expect(JSON.stringify(refused.body)).toContain(chat.rid);
    const opened = await open();
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const id = String((opened.body as { id: string }).id);
    const handed = await api(w.owner, 'POST', `/api/cases/${id}/messages`, {
      as: 'master',
      body: 'The room agent should ask.',
      waitOn: { role: 'room_agent' },
    });
    expect((handed.body as { code: string }).code).toBe('CASE_WAIT_TARGET_INVALID');
  });
});

describe('ISS-2078: a master post with no content', () => {
  it('is refused SUPPORT_POST_NO_CONTENT and writes nothing to the room; a short real answer posts', async () => {
    await roomHeard();
    const before = chat.linesIn(chat.rid).length;
    for (const text of ['x x x', '. . .']) {
      const out = await post({ rid: chat.rid, text });
      expect(out.status, JSON.stringify(out.body)).toBe(400);
      expect(refusalCodes(out.body)).toContain('SUPPORT_POST_NO_CONTENT');
    }
    expect(chat.linesIn(chat.rid)).toHaveLength(before);
    const real = await post({ rid: chat.rid, text: 'Đã xong ạ.' });
    expect(real.status, JSON.stringify(real.body)).toBe(201);
    // ISS-2092 c7: an edit is a post too
    const said = (real.body as { messageId: string }).messageId;
    const emptied = await api(
      w.owner,
      'PATCH',
      `/api/projects/${w.projectId}/support/master-posts/${said}`,
      { text: 'x x x' },
    );
    expect(emptied.status, JSON.stringify(emptied.body)).toBe(400);
    expect(refusalCodes(emptied.body)).toContain('SUPPORT_POST_NO_CONTENT');
  });
});
