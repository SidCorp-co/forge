import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-record.ts
// @direct-test-of packages/core/src/support/master-record-route.ts
//
// ISS-1885 (REQ-128 BC-10): a master has no room session, so `support.member` refuses it; it writes a member's
// role and a note with its own doors, on its own project's groups, and reads them back at the context door.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let thread = '';
const opened = async () => {
  if (thread) return;
  thread = await chat.say(chat.bob, 'Ai lo Customer Request vậy?');
  await expect
    .poll(
      async () =>
        (
          await rows(
            sql`SELECT 1 FROM support_actions WHERE external_id = ${thread} AND kind = 'message_in'`,
          )
        ).length,
      { timeout: 15_000 },
    )
    .toBe(1);
};
const door = async (name: string, body: unknown) => {
  await opened();
  return api(w.owner, 'POST', `/api/projects/${w.projectId}/support/${name}`, body);
};
const context = async () => {
  await opened();
  const read = await api(
    w.owner,
    'GET',
    `/api/projects/${w.projectId}/support/context?rid=${chat.rid}&thread=${thread}`,
  );
  expect(read.status, JSON.stringify(read.body)).toBe(200);
  return (
    read.body as {
      records: {
        rid: string;
        members: { username: string; roles: string[]; state: string; askFor: string | null }[];
        notes: { kind: string; text: string }[];
      }[];
    }
  ).records.find((r) => r.rid === chat.rid);
};

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({ rids: [chat.rid], masterVoice: { projects: [slug], readers: 'users' } });
}, 120_000);

afterAll(() => w.stop());

describe('what a master records about a room', () => {
  it('writes a role and a note with its own doors and reads both back in a later turn', async () => {
    const member = await door('master-members', {
      rid: chat.rid,
      member: 'thuan',
      roles: ['product'],
      askFor: 'Customer Request',
    });
    expect(member.status, JSON.stringify(member.body)).toBe(200);
    const note = await door('master-notes', {
      rid: chat.rid,
      text: 'Orders are confirmed by Thuan before 5pm; do not ask the shop.',
    });
    expect(note.status, JSON.stringify(note.body)).toBe(201);
    const record = await context();
    expect(record?.members).toMatchObject([
      { username: 'thuan', roles: ['product'], state: 'confirmed', askFor: 'Customer Request' },
    ]);
    expect(record?.notes.map((n) => n.text)).toEqual([
      'Orders are confirmed by Thuan before 5pm; do not ask the shop.',
    ]);
    const [audit] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_actions WHERE tool IN ('master_member', 'master_note') AND input->>'by' = ${w.ownerId}`,
    );
    expect(audit?.n).toBe(2);
  });

  it('replaces a note by its mark, and refuses an unknown mark by name', async () => {
    const first = (await door('master-notes', { rid: chat.rid, text: 'Close at 5pm.' })).body as {
      mark: string;
    };
    const next = await door('master-notes', {
      rid: chat.rid,
      text: 'Close at 6pm.',
      replaces: first.mark,
    });
    expect(next.status, JSON.stringify(next.body)).toBe(201);
    const texts = (await context())?.notes.map((n) => n.text) ?? [];
    expect(texts).toContain('Close at 6pm.');
    expect(texts).not.toContain('Close at 5pm.');
    const unknown = await door('master-notes', {
      rid: chat.rid,
      text: 'Close at 7pm.',
      replaces: 'deadbeef',
    });
    expect(refusalCodes(unknown.body)).toContain('SUPPORT_NOTE_UNKNOWN');
  });

  it('refuses a group of no binding of the project, and private data in a note, by name', async () => {
    const elsewhere = await door('master-members', {
      rid: 'SOMEOTHERROOM',
      member: 'thuan',
      roles: ['product'],
    });
    expect(elsewhere.status).toBe(404);
    expect(refusalCodes(elsewhere.body)).toContain('SUPPORT_CHANNEL_UNKNOWN');
    const secret = await door('master-notes', {
      rid: chat.rid,
      text: 'Ask thuan at thuan.private@example.com about the late orders.',
    });
    expect(refusalCodes(secret.body)).toContain('SUPPORT_CHANNEL_PRIVATE_DATA');
  });

  it('is no door of a stranger: a caller without project.write on the project is refused', async () => {
    const out = await api(w.stranger, 'POST', `/api/projects/${w.projectId}/support/master-notes`, {
      rid: chat.rid,
      text: 'a stranger writing',
    });
    expect(out.status).toBeGreaterThanOrEqual(403);
    expect(out.status).toBeLessThanOrEqual(404);
    const held = (await context())?.notes.map((n) => n.text) ?? [];
    expect(held).not.toContain('a stranger writing');
  });
});
