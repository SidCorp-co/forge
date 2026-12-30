import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { createTestFeedback, createTestIssue, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';
import { TRIAGE_ANSWERS } from '../helpers/triage-answers.js';

// @direct-test-of packages/core/src/support/carry-files.ts
// @direct-test-of packages/core/src/feedback/carry-files.ts
// @direct-test-of packages/core/src/feedback/triage.ts
// @direct-test-of packages/core/src/support/master-thread-read.ts
//
// ISS-1885 (REQ-128, roto's finding of 2026-12-18, SidCRM FB-62): a member's files are read once by a
// master and lost, so the feedback filed from the message and the issue built from it carried none and
// the builder stopped at "mockup 37 not found". The master's carry door has core fetch every file and
// picture of the message and store them on the item, and the feedback's triage onto an issue carries
// them on to the issue, where the builder reads them.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const carry = (body: unknown) =>
  api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-carries`, body);
const names = async (
  table: 'feedback_attachments' | 'issue_attachments',
  col: string,
  id: string,
) =>
  (
    await rows<{ name: string }>(
      sql.raw(`SELECT name FROM ${table} WHERE ${col} = '${id}'::uuid ORDER BY name`),
    )
  ).map((r) => r.name);
const idOf = async (key: string) =>
  (
    await rows<{ id: string }>(
      sql`SELECT id FROM feedback WHERE project_id = ${w.projectId}::uuid AND fb_seq = ${Number(key.slice(3))}`,
    )
  )[0]?.id as string;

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

describe('a master carries a member message files onto the record filed from it', () => {
  it('stores every file and picture on the feedback, carries them to the issue the feedback is routed to, and does so once', async () => {
    const issue = await createTestIssue(w.projectId, w.ownerId, 931, {
      status: 'open',
      createdAt: new Date(),
    });
    const fb = await createTestFeedback(w.projectId, w.ownerId, 930, [issue.id]);
    const sent = await chat.sayWithImages(chat.alice, 'Mockup 37 và phụ lục 40', [
      { name: 'mockup-37.png', mime: 'image/png', bytes: PNG },
      { name: 'phu-luc-40.docx', mime: DOCX, bytes: Buffer.from('PK-docx-bytes') },
    ]);
    await expect
      .poll(
        async () =>
          (
            await rows(
              sql`SELECT 1 FROM support_actions WHERE kind = 'message_in' AND external_id = ${sent.id}`,
            )
          ).length,
        { timeout: 15_000 },
      )
      .toBe(1);

    const first = await carry({ rid: chat.rid, message: sent.id, attachTo: fb });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toMatchObject({
      item: fb,
      carried: ['phu-luc-40.docx', 'mockup-37.png'],
      already: [],
      notCarried: [],
      complete: true,
      issues: { carried: 2, already: 0, notCarried: 0 },
    });
    const files = ['mockup-37.png', 'phu-luc-40.docx'];
    expect(await names('feedback_attachments', 'feedback_id', await idOf(fb))).toEqual(files);
    // the builder of the issue reads them from the issue itself
    expect(await names('issue_attachments', 'issue_id', issue.id)).toEqual(files);

    const again = await carry({ rid: chat.rid, message: sent.id, attachTo: fb });
    expect(again.body).toMatchObject({
      carried: [],
      already: ['phu-luc-40.docx', 'mockup-37.png'],
      complete: true,
    });
    expect(await names('feedback_attachments', 'feedback_id', await idOf(fb))).toEqual(files);
    expect(await names('issue_attachments', 'issue_id', issue.id)).toEqual(files);
  });

  it('carries onto an issue directly, and lists a file the chat server no longer holds without calling the carry complete', async () => {
    const issue = await createTestIssue(w.projectId, w.ownerId, 932, {
      status: 'open',
      createdAt: new Date(),
    });
    const sent = await chat.sayWithImages(chat.alice, 'Hai tệp', [
      { name: 'spec.docx', mime: DOCX, bytes: Buffer.from('PK-spec') },
      { name: 'gone.docx', mime: DOCX, bytes: Buffer.from('x'), status: 404 },
    ]);
    await expect
      .poll(
        async () =>
          (
            await rows(
              sql`SELECT 1 FROM support_actions WHERE kind = 'message_in' AND external_id = ${sent.id}`,
            )
          ).length,
        { timeout: 15_000 },
      )
      .toBe(1);
    const out = await carry({ rid: chat.rid, message: sent.id, attachTo: issue.key });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body).toMatchObject({
      carried: ['spec.docx'],
      complete: false,
      notCarried: [{ name: 'gone.docx', code: 'SUPPORT_FILE_GONE' }],
    });
    expect(await names('issue_attachments', 'issue_id', issue.id)).toEqual(['spec.docx']);
  });

  it('refuses by name: an unknown message, a message with no file, a target that is no item of the project', async () => {
    const issue = await createTestIssue(w.projectId, w.ownerId, 933, {
      status: 'open',
      createdAt: new Date(),
    });
    const plain = await chat.say(chat.alice, 'Chỉ có chữ');
    await expect
      .poll(
        async () =>
          (
            await rows(
              sql`SELECT 1 FROM support_actions WHERE kind = 'message_in' AND external_id = ${plain}`,
            )
          ).length,
        { timeout: 15_000 },
      )
      .toBe(1);
    const unknown = await carry({ rid: chat.rid, message: 'NoSuchMessage1', attachTo: issue.key });
    expect(refusalCodes(unknown.body)).toContain('SUPPORT_MESSAGE_UNKNOWN');
    const bare = await carry({ rid: chat.rid, message: plain, attachTo: issue.key });
    expect(refusalCodes(bare.body)).toContain('SUPPORT_FILE_UNKNOWN');
    const sent = await chat.sayWithImages(chat.alice, 'Một tệp', [
      { name: 'a.docx', mime: DOCX, bytes: Buffer.from('PK-a') },
    ]);
    await expect
      .poll(
        async () =>
          (
            await rows(
              sql`SELECT 1 FROM support_actions WHERE kind = 'message_in' AND external_id = ${sent.id}`,
            )
          ).length,
        { timeout: 15_000 },
      )
      .toBe(1);
    const nowhere = await carry({ rid: chat.rid, message: sent.id, attachTo: 'ISS-99999' });
    expect(refusalCodes(nowhere.body)).toContain('SUPPORT_FILE_TARGET_UNKNOWN');
    const room = await carry({ rid: 'NoSuchRoom1', message: sent.id, attachTo: issue.key });
    expect(refusalCodes(room.body)).toContain('SUPPORT_ROOM_UNKNOWN');
    expect(await names('issue_attachments', 'issue_id', issue.id)).toEqual([]);
  });
});

describe('a message whose text trips the secret filter', () => {
  it('still carries all its files: core drops the masking (owner 2026-12-17), so the record holds what was posted', async () => {
    const issue = await createTestIssue(w.projectId, w.ownerId, 934, {
      status: 'open',
      createdAt: new Date(),
    });
    const sent = await chat.sayWithImages(chat.alice, 'key sk-live-000 và mockup', [
      { name: 'mock-a.png', mime: 'image/png', bytes: PNG },
      { name: 'spec-b.docx', mime: DOCX, bytes: Buffer.from('PK-b') },
    ]);
    await expect
      .poll(
        async () =>
          (
            await rows(
              sql`SELECT 1 FROM support_actions WHERE kind = 'message_in' AND external_id = ${sent.id}`,
            )
          ).length,
        { timeout: 15_000 },
      )
      .toBe(1);
    // plant the filter's mark on the message, as the old secret filter wrote it
    await rows(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input)
          SELECT room_id, project_id, thread, 'secret_flagged', 'core', jsonb_build_object('message', ${sent.id}::text)
            FROM support_actions WHERE kind = 'message_in' AND external_id = ${sent.id} RETURNING id`,
    );
    const out = await carry({ rid: chat.rid, message: sent.id, attachTo: issue.key });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body).toMatchObject({ carried: ['spec-b.docx', 'mock-a.png'], complete: true });
    expect(await names('issue_attachments', 'issue_id', issue.id)).toEqual([
      'mock-a.png',
      'spec-b.docx',
    ]);
  });
});

describe('a feedback triaged onto an issue carries its files to that issue', () => {
  it('copies the item attachments onto the issue it files, with nobody stepping in', async () => {
    const fb = await createTestFeedback(w.projectId, w.ownerId, 940);
    const sent = await chat.sayWithImages(chat.alice, 'Mockup 35', [
      { name: 'mockup-35.png', mime: 'image/png', bytes: PNG },
    ]);
    await expect
      .poll(
        async () =>
          (
            await rows(
              sql`SELECT 1 FROM support_actions WHERE kind = 'message_in' AND external_id = ${sent.id}`,
            )
          ).length,
        { timeout: 15_000 },
      )
      .toBe(1);
    const put = await carry({ rid: chat.rid, message: sent.id, attachTo: fb });
    expect(put.body).toMatchObject({ carried: ['mockup-35.png'], complete: true });
    const triage = await api(
      w.owner,
      'POST',
      `/api/projects/${w.projectId}/feedback/${fb}/triage`,
      {
        route: 'issue',
        answers: TRIAGE_ANSWERS,
        createIssue: { title: 'Mockup 35 drift', description: 'From the room', priority: 'medium' },
      },
    );
    expect(triage.status, JSON.stringify(triage.body)).toBe(200);
    const [carried] = await rows<{ id: string }>(
      sql`SELECT r.issue_id AS id FROM feedback_route_issues r JOIN feedback f ON f.id = r.feedback_id
           WHERE f.project_id = ${w.projectId}::uuid AND f.fb_seq = 940`,
    );
    expect(carried?.id).toBeTruthy();
    expect(await names('issue_attachments', 'issue_id', carried?.id as string)).toEqual([
      'mockup-35.png',
    ]);
  });
});

describe('a member post carrying only a file (ISS-2366, FB-1780)', () => {
  const recorded = async (id: string) => {
    await expect
      .poll(
        async () =>
          (
            await rows(
              sql`SELECT 1 FROM support_actions WHERE kind = 'message_in' AND external_id = ${id}`,
            )
          ).length,
        { timeout: 15_000 },
      )
      .toBe(1);
    const [{ thread } = { thread: '' }] = await rows<{ thread: string }>(
      sql`SELECT thread FROM support_actions WHERE kind = 'message_in' AND external_id = ${id} LIMIT 1`,
    );
    return thread;
  };
  const readThread = (thread: string) =>
    api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/master-posts/threads/${thread}?rid=${chat.rid}`,
    );
  type Post = { by: string; message?: string; files?: { name: string; mime: string }[] };

  it('is listed by the thread read with its chat id, and that id carries its file onto the issue', async () => {
    const issue = await createTestIssue(w.projectId, w.ownerId, 950, {
      status: 'open',
      createdAt: new Date(),
    });
    const sent = await chat.sayWithImages(chat.alice, '', [
      { name: 'Digital.zip', mime: 'application/zip', bytes: Buffer.from('PK-zip-bytes') },
    ]);
    const thread = await recorded(sent.id);
    const read = await readThread(thread);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const posts = (read.body as { posts: Post[] }).posts.filter((p) => p.by === 'member');
    expect(posts.map((p) => p.message)).toContain(sent.id);
    const post = posts.find((p) => p.message === sent.id);
    expect(post?.files).toMatchObject([{ n: 1, name: 'Digital.zip', mime: 'application/zip' }]);

    const out = await carry({ rid: chat.rid, message: post?.message, attachTo: issue.key });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body).toMatchObject({ carried: ['Digital.zip'], complete: true });
    expect(await names('issue_attachments', 'issue_id', issue.id)).toEqual(['Digital.zip']);
  });

  it('is carried when named by the tree message id the read shows beside it', async () => {
    const issue = await createTestIssue(w.projectId, w.ownerId, 951, {
      status: 'open',
      createdAt: new Date(),
    });
    const sent = await chat.sayWithImages(chat.alice, '', [
      { name: 'Brand.zip', mime: 'application/zip', bytes: Buffer.from('PK-brand') },
    ]);
    const thread = await recorded(sent.id);
    const [tree] = await rows<{ id: string }>(
      sql`SELECT id FROM conversation_messages WHERE external_id = ${sent.id} AND role = 'user' LIMIT 1`,
    );
    expect(tree?.id, `no tree message for ${thread}`).toBeTruthy();
    const out = await carry({ rid: chat.rid, message: tree?.id, attachTo: issue.key });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body).toMatchObject({ carried: ['Brand.zip'], complete: true });
  });

  it('refuses an id it cannot resolve naming the thread read that gives the chat id', async () => {
    const issue = await createTestIssue(w.projectId, w.ownerId, 952, {
      status: 'open',
      createdAt: new Date(),
    });
    for (const message of ['NoSuchMessage2', '0b6c3a52-6b0e-4a7e-9d61-2f7f6f0f1a11']) {
      const out = await carry({ rid: chat.rid, message, attachTo: issue.key });
      expect(refusalCodes(out.body)).toContain('SUPPORT_MESSAGE_UNKNOWN');
      const detail = JSON.stringify(out.body);
      expect(detail).toContain('GET /api/projects/:id/support/master-posts/threads/<thread>?rid=');
      expect(detail).toContain('`message`');
    }
  });
});
