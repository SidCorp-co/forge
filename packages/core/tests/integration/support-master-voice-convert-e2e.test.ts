import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/rooms.ts
// @direct-test-of packages/core/src/support/master-voice-post.ts
// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/support/thread.ts
//
// ISS-1885 (REQ-128): converting an existing binding releases the room session it held, so the room has
// one voice (F11); the master's words reach the room as written, no screen and no scrub (F8, F9); and a
// master's answer in its own thread of a voiced operations room needs no report (F10).

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

const AS_WRITTEN =
  'Xong rồi: ISS-4242 đã land ở commit 3f9c2ab81d7e, token ghp_abcdefghijklmnopqrstuvwxyz0123456789 là của bên em.';
const post = (body: unknown) =>
  api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, body);
const sessionOfRoom = async () =>
  (
    await rows<{ session_id: string | null }>(
      sql`SELECT session_id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${w.projectId}::uuid`,
    )
  )[0]?.session_id ?? null;

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  await w.bind();
}, 120_000);

afterAll(() => w.stop());

let thread = '';

describe('converting an existing binding that holds a live session', () => {
  it('is saved, and the room held a session before', async () => {
    expect(await sessionOfRoom()).not.toBeNull();
    thread = await chat.say(chat.bob, 'Đơn 123 chưa thấy hàng.');
    const [row] = await rows<{ slug: string }>(
      sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
    );
    const saved = await w.retarget({ masterVoice: { projects: [String(row?.slug)] } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    await settleOutbox();
  });

  it('F11: the room ends with no session', async () => {
    await expect.poll(sessionOfRoom, { timeout: 20_000 }).toBeNull();
  });

  it('refuses the relay by name', async () => {
    const tell = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-tells`, {
      thread,
      rid: chat.rid,
      facts: 'Đơn đã giao.',
    });
    expect(refusalCodes(tell.body)).toContain('SUPPORT_RELAY_CLOSED');
  });

  it('F8, F9: the master speaks in a thread as written, and opens one as written', async () => {
    const said = await post({ thread, rid: chat.rid, text: AS_WRITTEN });
    expect(said.status, JSON.stringify(said.body)).toBe(201);
    expect(chat.linesIn(chat.rid).find((l) => l.tmid === thread)?.text).toBe(AS_WRITTEN);
    const opened = await post({ rid: chat.rid, text: AS_WRITTEN });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    expect(chat.linesIn(chat.rid).some((l) => !l.tmid && l.text === AS_WRITTEN)).toBe(true);
  });

  it('F9: the master reads the thread as written', async () => {
    const read = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/master-posts/threads/${thread}?rid=${chat.rid}`,
    );
    const posts = (read.body as { posts: { text: string }[] }).posts;
    expect(posts.some((p) => p.text === AS_WRITTEN)).toBe(true);
  });
});
