import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { createTestIssue, createTestRelease, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-promise.ts
// @direct-test-of packages/core/src/support/master-voice-post.ts
//
// ISS-1885 (roto 2026-12-18): a promise made in a voiced room's thread is data. The post naming it has core
// store one owed item before the words go out; it reaches the master's pass once due, and only a later
// delivered post naming it in `closes` settles it.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let thread = '';

const post = (body: unknown) =>
  api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, body);
const open = async () => {
  const { roomPromisesOwed } = await import('../../src/support/master-promise.js');
  return roomPromisesOwed(w.projectId);
};
const promised = (id: string) =>
  rows<{ id: string }>(sql`SELECT id FROM support_actions WHERE id = ${id}::uuid`);

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({
    rids: [chat.rid],
    support: { readers: 'users' },
    masterVoice: { projects: [slug] },
  });
}, 120_000);

afterAll(() => w.stop());

describe('a promise a master makes in a voiced thread', () => {
  it('is stored with the post, owed once due, and closed only by a delivered post naming it', async () => {
    thread = await chat.say(chat.bob, 'Mockup 37 còn lệch quy tắc cũ.');
    const made = await post({
      thread,
      rid: chat.rid,
      text: 'Em sẽ hỏi anh một lượt riêng về 4 chỗ lệch.',
      promise: { what: 'ask the 4 mockup mismatches in one round', dueInHours: 1 },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const id = (made.body as { promise?: string }).promise ?? '';
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await promised(id)).toHaveLength(1);
    // not due yet: nothing is owed
    expect(await open()).toEqual([]);
    await rows(
      sql`UPDATE support_actions SET input = jsonb_set(input, '{dueAt}', to_jsonb(${new Date(Date.now() - 3_600_000).toISOString()}::text)) WHERE id = ${id}::uuid`,
    );
    const owed = await open();
    expect(owed.map((o) => [o.id, o.thread, o.what])).toEqual([
      [id, thread, 'ask the 4 mockup mismatches in one round'],
    ]);

    const closed = await post({
      thread,
      rid: chat.rid,
      text: 'Anh chọn giúp em: 1a hay 1b? Em đề xuất 1b.',
      closes: id,
    });
    expect(closed.status, JSON.stringify(closed.body)).toBe(201);
    expect(await open()).toEqual([]);

    const again = await post({ thread, rid: chat.rid, text: 'Một lần nữa.', closes: id });
    expect(again.status).toBe(409);
    expect(refusalCodes(again.body)).toContain('SUPPORT_PROMISE_CLOSED');
  });

  it('refuses a close naming no promise of this thread, by name, and posts nothing', async () => {
    const before = chat.linesIn(chat.rid).length;
    const unknown = await post({
      thread,
      rid: chat.rid,
      text: 'Đã xong.',
      closes: '00000000-0000-4000-8000-000000000000',
    });
    expect(unknown.status).toBe(404);
    expect(refusalCodes(unknown.body)).toContain('SUPPORT_PROMISE_UNKNOWN');

    const other = await chat.say(chat.bob, 'Một việc khác.');
    const made = await post({
      thread,
      rid: chat.rid,
      text: 'Em sẽ gửi anh bản sửa.',
      promise: { what: 'send the corrected mockup' },
    });
    const id = (made.body as { promise?: string }).promise ?? '';
    const before2 = chat.linesIn(chat.rid).length;
    const wrongThread = await post({ thread: other, rid: chat.rid, text: 'Đây.', closes: id });
    expect(refusalCodes(wrongThread.body)).toContain('SUPPORT_PROMISE_UNKNOWN');
    expect(chat.linesIn(chat.rid)).toHaveLength(before2);
    expect(before2).toBeGreaterThan(before);
  });

  it('is refused at a thread opening, which has no thread to hold it', async () => {
    const opening = await post({
      rid: chat.rid,
      text: 'Anh duyệt giúp em mục này.',
      promise: { what: 'follow up' },
    });
    expect(opening.status).toBe(409);
    expect(refusalCodes(opening.body)).toContain('SUPPORT_PROMISE_NOT_VOICED');
  });
});

describe('FB-1739: a promise naming an issue is made to wait on it', () => {
  it('a promise naming an issue key with no `waitsOn` is recorded, and the answer warns and teaches the field', async () => {
    const t = await chat.say(chat.bob, 'Bao giờ bản sửa lên?');
    const made = await post({
      thread: t,
      rid: chat.rid,
      text: 'Khi bản sửa lên em báo anh.',
      promise: { what: 'post to the room when ISS-323 is live', dueInHours: 72 },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const body = made.body as { promise?: string; warnings?: { code: string; detail: string }[] };
    expect(body.warnings?.map((x) => x.code)).toEqual(['SUPPORT_PROMISE_WAITS_ON_NOTHING']);
    expect(body.warnings?.[0]?.detail).toContain('"waitsOn":"issue ISS-323 live"');
    const [row] = await rows<{ waits: string | null }>(
      sql`SELECT input->>'waitsOn' AS waits FROM support_actions WHERE id = ${body.promise ?? ''}::uuid`,
    );
    expect(row?.waits, 'warned, never guessed').toBeNull();
  });

  it('ISS-2288 c135: a promise naming a release, to come or already shipped, with no `waitsOn` is warned the same way', async () => {
    await createTestRelease(w.projectId, '0.53.0', [], new Date());
    for (const version of ['0.99.0', '0.53.0']) {
      const t = await chat.say(chat.bob, `Bản ${version} lên thì báo anh nhé.`);
      const made = await post({
        thread: t,
        rid: chat.rid,
        text: 'Lên bản đó em báo anh.',
        promise: { what: `tell the room once release ${version} is out.`, dueInHours: 72 },
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const body = made.body as { promise?: string; warnings?: { code: string; detail: string }[] };
      // red before: a release named in the promise drew no warning at all
      expect(
        body.warnings?.map((x) => x.code),
        version,
      ).toEqual(['SUPPORT_PROMISE_WAITS_ON_NOTHING']);
      const said = body.warnings?.[0]?.detail ?? '';
      expect(said).toContain(`names release ${version} but waits on nothing`);
      expect(said).toContain('only its stated time brings it back');
      expect(said).toContain(`"waitsOn":"release ${version}"`);
      expect(said).toContain(String(body.promise));
    }
  });

  it('records the wait it names, with no warning', async () => {
    const { key } = await createTestIssue(w.projectId, w.ownerId, 323, {
      status: 'in_progress',
      createdAt: new Date(),
    });
    const t = await chat.say(chat.bob, 'Báo em khi xong nhé.');
    const made = await post({
      thread: t,
      rid: chat.rid,
      text: 'Xong em báo.',
      promise: { what: `tell the room when ${key} is live`, waitsOn: `issue ${key} live` },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const body = made.body as { promise?: string; warnings?: unknown };
    expect(body.warnings).toBeUndefined();
    const [row] = await rows<{ waits: string | null }>(
      sql`SELECT input->>'waitsOn' AS waits FROM support_actions WHERE id = ${body.promise ?? ''}::uuid`,
    );
    expect(row?.waits).toBe(`issue ${key} live`);
  });

  it('refuses a wait on an issue the project does not hold, by name, posting nothing (FB-1739)', async () => {
    const t = await chat.say(chat.bob, 'Báo em khi bản kia xong.');
    const lines = chat.linesIn(chat.rid).length;
    const made = await post({
      thread: t,
      rid: chat.rid,
      text: 'Xong em báo.',
      promise: { what: 'tell the room when ISS-99998 is live', waitsOn: 'issue ISS-99998 live' },
    });
    expect(refusalCodes(made.body as Record<string, unknown>)).toEqual([
      'SUPPORT_PROMISE_WAIT_ISSUE_UNKNOWN',
    ]);
    expect(chat.linesIn(chat.rid)).toHaveLength(lines);
  });
});
