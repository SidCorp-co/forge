import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { getStorage } from '../../src/integrations/index.js';
import { holderNames } from '../../src/permissions/index.js';
import { api, patToken } from '../helpers/api.js';
import { createTestIssue, rows } from '../helpers/factories.js';
import { cutAndAsk } from '../helpers/release-approval.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-release-decision.ts
// @direct-test-of packages/core/src/support/release-decision.ts
// @direct-test-of packages/core/src/support/master-voice-post.ts
// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/support/master-post-refusals.ts
// @direct-test-of packages/core/src/support/master-record-route.ts
// @direct-test-of packages/core/src/support/access.ts
// @direct-test-of packages/core/src/support/master-post-images.ts
// @direct-test-of packages/core/src/support/master-thread-read.ts
// @direct-test-of packages/core/src/support/master-room-read.ts
// @direct-test-of packages/core/src/support/master-thread-route.ts
// @direct-test-of packages/core/src/support/reply-shape-days.ts
// @direct-test-of packages/contracts/src/support-channel.ts
//

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let slug = '';
let issueId = '';

const RULING = 'release-go-by-bob';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

const recorded = (id: string) =>
  rows(sql`SELECT 1 FROM support_actions WHERE external_id = ${id} AND kind = 'message_in'`);
const door = (path: string, body: unknown) =>
  api(w.owner, 'POST', `/api/projects/${w.projectId}/support/${path}`, body);

/** `who` writes `text` in the voiced room; its id is the thread it opens. */
async function said(who: typeof chat.bob, text: string): Promise<string> {
  const id = await chat.say(who, text);
  await expect.poll(async () => (await recorded(id)).length, { timeout: 15_000 }).toBe(1);
  return id;
}

const decide = (message: string, version: string, decision: 'approve' | 'return' = 'approve') =>
  door('master-release-decisions', {
    rid: chat.rid,
    thread: message,
    message,
    project: slug,
    version,
    decision,
    ...(decision === 'return' ? { reason: 'giữ lại, chưa test xong' } : {}),
  });

const decidedRow = async (id: string) =>
  (
    await rows<{
      decision: string | null;
      decided_by_chat_name: string | null;
      reason: string | null;
    }>(sql`SELECT decision, decided_by_chat_name, reason FROM release_approvals WHERE id = ${id}`)
  )[0];

async function attach(name: string, mime: string, bytes: Buffer): Promise<string> {
  const { path } = await getStorage().put(`iss2180/${randomUUID()}/${name}`, bytes, mime);
  const [row] = await rows<{ id: string }>(sql`
    INSERT INTO issue_attachments (issue_id, uploader_id, name, path, mime, size)
    VALUES (${issueId}, ${w.ownerId}, ${name}, ${path}, ${mime}, ${bytes.length}) RETURNING id`);
  return String(row?.id);
}

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({ rids: [chat.rid], masterVoice: { projects: [slug], readers: 'users' } });
  const put = await api(w.owner, 'PUT', `/api/projects/${w.projectId}/knowledge/${RULING}`, {
    title: 'Releases go on bob’s word',
    body: 'Owner ruling: bob decides whether a release goes to production.',
    kind: 'rule',
    confidence: 'verified',
    source: 'owner ruling, ISS-2199',
    scope: 'releases of this project',
    recheckWhen: 'the owner names another release decider',
    metadata: {
      deciders: [
        {
          member: 'bob',
          speaker: { source: 'rocketchat', externalId: chat.bob.userId },
          acts: ['release'],
        },
      ],
    },
  });
  expect(put.status, JSON.stringify(put.body)).toBeLessThan(300);
  issueId = (
    await createTestIssue(w.projectId, w.ownerId, 7001, { status: 'open', createdAt: new Date() })
  ).id;
}, 120_000);

afterAll(() => w.stop());

describe("ISS-2199: a declared decider's go in a room the master voices is recorded by the master", () => {
  it('refuses the room session act for a master, which is why the master needs a door of its own', async () => {
    const message = await said(chat.bob, 'Ok cho lên 0.80.0');
    const out = await door('session/release-decisions', {
      thread: message,
      message,
      project: slug,
      version: '0.80.0',
      decision: 'approve',
    });
    expect(refusalCodes(out.body)).toContain('SUPPORT_NOT_THE_ROOM_SESSION');
    expect(JSON.stringify(out.body)).toContain('master-release-decisions');
  });

  it('records the declared decider’s go citing their message, and the release moves', async () => {
    const { approvalId } = await cutAndAsk(w.projectId, w.ownerId, '0.80.0');
    const message = await said(chat.bob, 'Ok cho lên 0.80.0 nhé');
    const out = await decide(message, '0.80.0');
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    expect(out.body).toMatchObject({
      decision: 'approve',
      version: '0.80.0',
      decidedBy: '@bob',
      declaredBy: `knowledge:${RULING}`,
    });
    const row = await decidedRow(approvalId);
    expect(row).toMatchObject({ decision: 'approved', decided_by_chat_name: '@bob' });
    expect(row?.reason).toContain(message);
    expect(row?.reason).toContain('Ok cho lên 0.80.0 nhé');
    const [audit] = await rows<{
      actor_kind: string;
      actor_label: string | null;
      input: { by?: string; message?: string; voice?: string };
    }>(sql`SELECT actor_kind, actor_label, input FROM support_actions
            WHERE project_id = ${w.projectId}::uuid AND tool = 'release_decision' AND kind = 'operation'
            ORDER BY created_at DESC LIMIT 1`);
    expect(audit).toMatchObject({
      actor_kind: 'core',
      actor_label: 'master',
      input: { by: w.ownerId, message, voice: 'master' },
    });
  });

  it('records the declared decider’s hold as a return with their why', async () => {
    const { approvalId } = await cutAndAsk(w.projectId, w.ownerId, '0.81.0');
    const message = await said(chat.bob, 'Khoan, giữ 0.81.0 lại');
    const out = await decide(message, '0.81.0', 'return');
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    expect(await decidedRow(approvalId)).toMatchObject({ decision: 'returned' });
  });

  it('refuses a message from someone neither linked nor declared, naming the link and the declaration, recording nothing (ISS-2279 c73)', async () => {
    const { approvalId } = await cutAndAsk(w.projectId, w.ownerId, '0.82.0');
    const message = await said(chat.carol, 'cho lên 0.82.0 luôn');
    const out = await decide(message, '0.82.0');
    expect(refusalCodes(out.body), JSON.stringify(out.body)).toEqual([
      'SUPPORT_DECIDER_NOT_DECLARED',
      'SUPPORT_DECIDER_NOT_LINKED',
    ]);
    const told = JSON.stringify(out.body);
    expect(told).toContain('metadata.deciders[].speaker');
    expect(told).toContain('speaker-links/named');
    expect(told).toContain('a project admin');
    for (const name of await holderNames('releases.approve', w.projectId))
      expect(told).toContain(name);
    expect(told).not.toContain('holds no Forge account');
    expect(await decidedRow(approvalId)).toMatchObject({ decision: null });
  });

  it('sidpeak 0.93.1: a go from a chat account linked to a release approver decides as that approver, named (ISS-2279 c73)', async () => {
    const named = await api(w.owner, 'POST', `/api/projects/${w.projectId}/speaker-links/named`, {
      source: 'rocketchat',
      externalId: chat.alice.userId,
      userId: w.ownerId,
      reason: 'FB-1898: roto holds the approving Forge account',
    });
    expect(named.status, JSON.stringify(named.body)).toBe(201);
    const { approvalId } = await cutAndAsk(w.projectId, w.ownerId, '0.84.0');
    const message = await said(chat.alice, 'go 0.84.0');
    // a master calls with its checkout credential, a token the act then runs on for the approver
    const master = await patToken(w.ownerId, [w.projectId], 'master');
    const out = await api(
      master,
      'POST',
      `/api/projects/${w.projectId}/support/master-release-decisions`,
      {
        rid: chat.rid,
        thread: message,
        message,
        project: slug,
        version: '0.84.0',
        decision: 'approve',
      },
    );
    expect(out.status, JSON.stringify(out.body)).toBe(201);
    const approver = (out.body as { approver?: string }).approver;
    expect(await holderNames('releases.approve', w.projectId)).toContain(approver);
    const [row] = await rows<{ decision: string | null; decided_by_user: string | null }>(sql`
      SELECT decision, decided_by_user FROM release_approvals WHERE id = ${approvalId}`);
    expect(row).toMatchObject({ decision: 'approved', decided_by_user: w.ownerId });
  });

  it('refuses a message id that is no member’s message of the room, deciding nothing', async () => {
    const { approvalId } = await cutAndAsk(w.projectId, w.ownerId, '0.83.0');
    const out = await decide('no-such-message', '0.83.0');
    expect(refusalCodes(out.body)).toEqual(['SUPPORT_RELEASE_DECISION_NOT_HIS_MESSAGE']);
    expect(await decidedRow(approvalId)).toMatchObject({ decision: null });
  });

  it('refuses a room the project does not hold, by name', async () => {
    const message = await said(chat.bob, 'ok 0.83.0');
    const out = await door('master-release-decisions', {
      rid: 'NOSUCHROOM',
      thread: message,
      message,
      project: slug,
      version: '0.83.0',
      decision: 'approve',
    });
    expect(refusalCodes(out.body)).toEqual(['SUPPORT_ROOM_UNKNOWN']);
  });
});

describe('ISS-2180: a master posts a picture in a room it voices', () => {
  it('posts the upload after its text in the member’s thread', async () => {
    const thread = await said(chat.bob, 'Cho mình xem ảnh màn hình nhé.');
    const shot = await attach('shot.png', 'image/png', PNG);
    const res = await door('master-posts', {
      rid: chat.rid,
      thread,
      text: 'Ảnh màn hình đây.',
      attachments: [{ target: 'issue', attachmentId: shot }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const inThread = chat.linesIn(chat.rid).filter((l) => l.tmid === thread);
    expect(inThread.map((l) => l.text)).toContain('Ảnh màn hình đây.');
    expect(inThread.filter((l) => l.file)).toHaveLength(1);
  });

  it('opens a thread with the picture where no thread is named', async () => {
    const shot = await attach('open.png', 'image/png', PNG);
    const res = await door('master-posts', {
      rid: chat.rid,
      text: 'Bản dựng mới, ảnh bên dưới.',
      attachments: [{ target: 'issue', attachmentId: shot }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const thread = (res.body as { thread: string }).thread;
    expect(chat.linesIn(chat.rid).filter((l) => l.tmid === thread && l.file)).toHaveLength(1);
  });

  it('refuses an upload that is no picture by name before any word is posted', async () => {
    const thread = await said(chat.bob, 'Gửi mình tệp.');
    const text = await attach('notes.txt', 'text/plain', Buffer.from('hello'));
    const before = chat.linesIn(chat.rid).length;
    const res = await door('master-posts', {
      rid: chat.rid,
      thread,
      text: 'Tệp đây.',
      attachments: [{ target: 'issue', attachmentId: text }],
    });
    expect(refusalCodes(res.body)).toEqual(['SUPPORT_POST_IMAGE_NOT_AN_IMAGE']);
    expect(chat.linesIn(chat.rid).length).toBe(before);
  });
});

// ISS-1717 c23: a picture from the master's checkout, read and sent by its CLI, posts like an upload;
// a path out of the checkout, a file that is no picture by its bytes, or one over the cap posts nothing.
describe('ISS-1717 c23: a master posts a picture from its checkout in a room it voices', () => {
  const b64 = (b: Buffer) => b.toString('base64');
  const JPEG = Buffer.from('ffd8ffe000104a464946', 'hex');
  const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');
  const WEBP = Buffer.concat([Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1')]);
  const file = (path: string, bytes: Buffer) => ({
    target: 'checkout',
    path,
    contentBase64: b64(bytes),
  });

  it('posts png, jpg, webp and gif files after its text, recording each path', async () => {
    const thread = await said(chat.bob, 'Cho mình xem các ảnh của bản dựng.');
    const res = await door('master-posts', {
      rid: chat.rid,
      thread,
      text: 'Các ảnh đây.',
      attachments: [
        file('docs/shots/home.png', PNG),
        file('docs/shots/menu.jpg', JPEG),
        file('docs/shots/cart.webp', WEBP),
        file('anim.gif', GIF),
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const posted = (res.body as { attachments: { path: string; mime: string }[] }).attachments;
    expect(posted.map((a) => [a.path, a.mime])).toEqual([
      ['docs/shots/home.png', 'image/png'],
      ['docs/shots/menu.jpg', 'image/jpeg'],
      ['docs/shots/cart.webp', 'image/webp'],
      ['anim.gif', 'image/gif'],
    ]);
    expect(chat.linesIn(chat.rid).filter((l) => l.tmid === thread && l.file)).toHaveLength(4);
  });

  it.each([
    ['an absolute path', file('/etc/shot.png', PNG), 'SUPPORT_POST_FILE_OUTSIDE_CHECKOUT'],
    ['a traversal', file('../other-repo/shot.png', PNG), 'SUPPORT_POST_FILE_OUTSIDE_CHECKOUT'],
    ['a nested traversal', file('docs/../../shot.png', PNG), 'SUPPORT_POST_FILE_OUTSIDE_CHECKOUT'],
    ['a home path', file('~/shot.png', PNG), 'SUPPORT_POST_FILE_OUTSIDE_CHECKOUT'],
    ['a text file', file('notes.txt', Buffer.from('hello')), 'SUPPORT_POST_IMAGE_NOT_AN_IMAGE'],
    [
      'text named as a picture',
      file('fake.png', Buffer.from('not a png')),
      'SUPPORT_POST_IMAGE_NOT_AN_IMAGE',
    ],
    ['a jpeg named .png', file('wrong.png', JPEG), 'SUPPORT_POST_IMAGE_NOT_AN_IMAGE'],
    [
      'an oversize picture',
      file('big.png', Buffer.concat([PNG, Buffer.alloc(4_000_001 - PNG.length)])),
      'SUPPORT_POST_IMAGE_TOO_LARGE',
    ],
  ])('refuses %s by name and posts nothing', async (_what, item, code) => {
    const thread = await said(chat.bob, `Gửi mình ảnh ${randomUUID().slice(0, 6)}.`);
    const lines = chat.linesIn(chat.rid).length;
    const staged = chat.media.size;
    const res = await door('master-posts', {
      rid: chat.rid,
      thread,
      text: 'Ảnh đây.',
      attachments: [file('ok.png', PNG), item],
    });
    expect(refusalCodes(res.body), JSON.stringify(res.body).slice(0, 400)).toEqual([code]);
    expect(JSON.stringify(res.body)).toContain(`checkout file ${item.path}`);
    expect(chat.linesIn(chat.rid).length, 'no text, no picture').toBe(lines);
    expect(chat.media.size, 'nothing uploaded to the chat server').toBe(staged);
  });

  it('refuses a checkout file in a room it does not voice, as any file', async () => {
    const res = await door('master-posts', {
      rid: chat.rid2,
      text: 'Ảnh đây.',
      report: 'release 0.1.0',
      attachments: [file('ok.png', PNG)],
    });
    expect(refusalCodes(res.body)).toEqual(['SUPPORT_MASTER_POST_FILE']);
  });
});

// ISS-2318 c4: the draft check's picture flag names the exact post that carries the picture; following it
// attaches the shot, the thread read shows it, and the day's measure counts the post as owed and carried.
describe('ISS-2318 c4: a master follows the picture flag and its post carries the shot', () => {
  const screen = 'Nút hoàn tiền nằm góc phải trên của trang đơn hàng.\nMở đơn hàng để thấy nút.';

  it('the flag names the call, the call posts the picture, and the thread read shows it', async () => {
    const thread = await said(chat.bob, 'Nút hoàn tiền ở đâu vậy?');
    const check = await door('master-draft-checks', { draft: screen, rid: chat.rid, thread });
    expect(check.status, JSON.stringify(check.body)).toBe(200);
    const flags = (check.body as { flags: string[] }).flags.join('\n');
    expect(flags).toContain('ROOM_REPLY_SCREEN_NO_PICTURE');
    const call = new RegExp(
      `forge-runner api projects/${w.projectId}/support/master-posts -X POST -d '([^']+)'`,
    ).exec(flags);
    expect(call?.[1], flags).toBeTruthy();
    const body = JSON.parse(String(call?.[1])) as { attachments: { path: string }[] };
    expect(body).toMatchObject({ rid: chat.rid, thread });
    // what `forge-runner api` does with a checkout file: reads it into contentBase64
    const res = await door('master-posts', {
      ...body,
      text: screen,
      attachments: body.attachments.map((a) => ({ ...a, contentBase64: PNG.toString('base64') })),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(JSON.stringify(res.body)).not.toContain('NO_PICTURE');
    const read = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/master-posts/threads/${thread}?rid=${chat.rid}`,
    );
    const posts = (read.body as { posts: { by: string; attached?: string[] }[] }).posts;
    expect(posts.find((p) => p.by === 'master')?.attached).toEqual(['shot.png']);
    const days = await api(w.owner, 'GET', `/api/projects/${w.projectId}/support/reply-shape-days`);
    const today = (
      days.body as { days: { pictures: { owed: number; carried: number } }[] }
    ).days.at(-1);
    expect(today?.pictures.carried).toBeGreaterThanOrEqual(1);
    expect(today?.pictures.owed).toBeGreaterThanOrEqual(today?.pictures.carried ?? 0);
  });

  it('a post that names a screen with no picture stands, and its answer names the same call', async () => {
    const thread = await said(chat.bob, 'Màn hình in hoá đơn ở đâu?');
    const res = await door('master-posts', { rid: chat.rid, thread, text: screen });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const note = (res.body as { note?: string }).note ?? '';
    expect(note).toContain('ROOM_REPLY_SCREEN_NO_PICTURE');
    expect(note).toContain('"attachments":[{"target":"checkout","path":"shot.png"}]');
    expect(note).toContain(`"thread":"${thread}"`);
  });
});

describe('FB-1857: a master lists and reads its own bound room by its rid', () => {
  it('planted: the rid as the thread answers the room’s recent top-level messages and threads, each with its read', async () => {
    const channels = await api(w.owner, 'GET', `/api/projects/${w.projectId}/support/channels`);
    expect(JSON.stringify(channels.body), 'the room is one the channels read lists').toContain(
      chat.rid,
    );
    const first = await said(chat.bob, 'FB1857 top one: bản 1.2.0 đã nộp store chưa?');
    const reply = await chat.say(chat.alice, 'FB1857 reply: chưa, mai nộp', first);
    await expect.poll(async () => (await recorded(reply)).length, { timeout: 15_000 }).toBe(1);
    const second = await said(chat.alice, 'FB1857 top two: socialMedia trả lời rồi');
    const room = `/api/projects/${w.projectId}/support/master-posts/threads/${chat.rid}`;
    type Read = {
      posts: { text: string; message: string | null }[];
      threads: { thread: string; posts: number; last?: { text: string }; read: string }[];
    };
    for (const path of [`${room}?rid=${chat.rid}`, room]) {
      const read = await api(w.owner, 'GET', path);
      // red before: SUPPORT_THREAD_UNKNOWN, no message of the room has the room's id
      expect(read.status, JSON.stringify(read.body)).toBe(200);
      const body = read.body as Read;
      const texts = body.posts.map((p) => p.text);
      expect(texts.indexOf('FB1857 top one: bản 1.2.0 đã nộp store chưa?')).toBeLessThan(
        texts.indexOf('FB1857 top two: socialMedia trả lời rồi'),
      );
      expect(texts).not.toContain('FB1857 reply: chưa, mai nộp');
      expect(body.threads.slice(0, 2).map((t) => t.thread)).toEqual([second, first]);
      const opened = body.threads.find((t) => t.thread === first);
      expect(opened).toMatchObject({ posts: 2, last: { text: 'FB1857 reply: chưa, mai nộp' } });
      expect(opened?.read).toBe(
        `GET /api/projects/${w.projectId}/support/master-posts/threads/${first}?rid=${chat.rid}`,
      );
    }
    const whole = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/master-posts/threads/${first}?rid=${chat.rid}`,
    );
    expect((whole.body as Read).posts.map((p) => p.text)).toContain('FB1857 reply: chưa, mai nộp');
    const one = await api(w.owner, 'GET', `${room}?rid=${chat.rid}&n=1`);
    expect((one.body as Read).threads.map((t) => t.thread)).toEqual([second]);
    expect(String((one.body as { earlier?: string }).earlier)).toContain(
      'older threads were left out',
    );
  });
});
