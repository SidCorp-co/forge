import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token is sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { randomUUID } from 'node:crypto';
import { getStorage } from '../../src/integrations/index.js';
import { api, userToken } from '../helpers/api.js';
import { createTestIssue, createTestProject, createTestUser, rows } from '../helpers/factories.js';
import { AgentWorld, agentBlock } from '../helpers/support-agent-world.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';

// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/support/master-tell.ts
// @direct-test-of packages/core/src/support/master-post-images.ts
// @direct-test-of packages/core/src/integrations/rocketchat/room-media.ts
// @direct-test-of packages/core/src/uploads/index.ts
// @direct-test-of packages/contracts/src/support-channel.ts
// @direct-test-of packages/contracts/src/support-master-tell.ts
//
// ISS-1024 (FB-526): the agenfold owner asked for his agent's release checks to reach his thread with
// their screenshots, and a master's post carried text only. A post now names up to four images by
// their Forge upload ids; each is checked before anything is posted, uploaded unposted, and posted
// after the text in the same room and thread, through the same admission the text takes. An item that
// is no image, too large, unreadable to the caller or unknown is refused by name, nothing posted.
//
// ISS-1238 (FB-643): the owner asked for a multi-step guide as one PDF in one message, and the door
// took pictures only, so a master posted a tall PNG. A post now takes a PDF beside pictures, posted
// the same way under a neutral name, at most `ROOM_DOCUMENT_CAPS.bytes`; any other type is refused.
//
// ISS-1568 (owner, 2026-12-04): the file capability moves with the voice. A master posts no file
// itself (master-posts refuses `attachments`, SUPPORT_MASTER_POST_FILE); it names the uploads in
// master-tells and the room's agent posts them in the thread, in a users' room too, through the same
// check, stage and post path. Every case below goes through master-tells.
//
// The world binds the agent over two groups: rid, read by users, and rid2, the owner's room.

const w = new AgentWorld();
let chat: StandInRocketChat;
let owner = '';
let issueId = '';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const JPEG = Buffer.from('ffd8ffe000104a464946', 'hex');
const ZIP = Buffer.from('504b0304140000000000', 'hex');
const PDF = Buffer.from('%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'latin1');
const RESULT = 'Đã kiểm tra bản phát hành, ảnh chụp màn hình bên dưới.';

let room2Thread = '';
/** A master's files for `thread` (default: a thread of the owner's room), handed over as facts. */
const post = (body: { text: string; thread?: string; rid?: string; attachments?: unknown }) =>
  api(owner, 'POST', `/api/projects/${w.projectId}/support/master-tells`, {
    thread: body.thread ?? room2Thread,
    facts: body.text,
    ...(body.rid ? { rid: body.rid } : {}),
    attachments: body.attachments,
  });
const masterPost = (body: unknown) =>
  api(owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, body);
/** The file lines of a thread: the agent's own words are its to write and no part of what is checked. */
const filesIn = (rid: string, thread: string) => w.threadLines(rid, thread).filter((l) => l.file);
const refusalsOf = (res: { body: unknown }) =>
  (res.body as { error?: { refusals?: { code: string; path: string; detail: string }[] } }).error
    ?.refusals ?? [];
const allLines = () => chat.linesIn(chat.rid).length + chat.linesIn(chat.rid2).length;

/** An upload on an issue, as `POST /api/issues/:id/attachments` stores one; `size` overrides the row's. */
async function attach(
  onIssue: string,
  name: string,
  mime: string,
  bytes: Buffer,
  size = bytes.length,
): Promise<string> {
  const { path } = await getStorage().put(`iss1024/${randomUUID()}/${name}`, bytes, mime);
  const [row] = await rows<{ id: string }>(sql`
    INSERT INTO issue_attachments (issue_id, uploader_id, name, path, mime, size)
    VALUES (${onIssue}, ${w.ownerId}, ${name}, ${path}, ${mime}, ${size}) RETURNING id`);
  return String(row?.id);
}
const issueImage = (attachmentId: string) => ({ target: 'issue', attachmentId });

beforeAll(async () => {
  await w.openAgent();
  chat = w.stand;
  owner = await userToken(w.ownerId);
  issueId = w.issueId;
  const users = await w.retarget({
    agent: { ...agentBlock([w.devTarget], chat.rid2), readers: 'users' },
  });
  if (users.status >= 300) throw new Error(`binding users: ${JSON.stringify(users.body)}`);
  await w.settleWarm();
  room2Thread = chat.wroteWhileAway(
    chat.rid2,
    chat.alice,
    'Gửi tôi các tệp của bản phát hành?',
    new Date(),
    { bot: true },
  );
}, 120_000);

afterAll(() => w.stop());

describe("ISS-1024, ISS-1568: the files a master names in master-tells are posted in the thread by the agent's door", () => {
  it('posts both images in the thread under neutral names, and the record names them', async () => {
    const asked = await chat.sayIn(chat.rid2, chat.alice, 'Bản phát hành mới đã chạy chưa?');
    const first = await attach(issueId, 'release-home.png', 'image/png', PNG);
    const second = await attach(issueId, 'release-cart.jpg', 'image/jpeg', JPEG);
    const res = await post({
      text: RESULT,
      thread: asked,
      attachments: [issueImage(first), issueImage(second)],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const lines = filesIn(chat.rid2, asked);
    expect(lines.map((l) => l.file?.mime)).toEqual(['image/png', 'image/jpeg']);
    expect(lines.every((l) => l.tmid === asked)).toBe(true);
    expect(lines[0]?.file?.bytes.equals(PNG)).toBe(true);
    expect(lines[1]?.file?.bytes.equals(JPEG)).toBe(true);
    // ISS-1568 (owner, 2026-12-04): the room sees the upload's own file name, never a neutral one
    expect(lines.map((l) => l.file?.name)).toEqual(['release-home.png', 'release-cart.jpg']);
    expect(res.body).toMatchObject({
      tellId: expect.any(String),
      told: false,
      rid: chat.rid2,
      thread: asked,
      attachments: [
        { attachmentId: first, messageId: lines[0]?.id },
        { attachmentId: second, messageId: lines[1]?.id },
      ],
    });
    const [act] = await rows<{ attachments: unknown }>(sql`
      SELECT input->'attachments' AS attachments FROM support_actions
       WHERE project_id = ${w.projectId}::uuid AND tool = 'master_tell' AND thread = ${asked}`);
    expect(act?.attachments).toEqual([
      expect.objectContaining({ attachmentId: first, name: 'release-home.png', size: PNG.length }),
      expect.objectContaining({
        attachmentId: second,
        name: 'release-cart.jpg',
        size: JPEG.length,
      }),
    ]);
  });
});

describe("ISS-1238, ISS-1568: a PDF goes in one message, in a users' room as well", () => {
  it("posts the PDF in the asker's thread of the owner's room under a neutral name, and records it", async () => {
    const asked = await chat.sayIn(chat.rid2, chat.alice, 'Cho tôi xin hướng dẫn sử dụng?');
    const guide = await attach(issueId, 'Huong dan 12 buoc.pdf', 'application/pdf', PDF);
    const res = await post({ text: RESULT, thread: asked, attachments: [issueImage(guide)] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const lines = filesIn(chat.rid2, asked);
    expect(lines.map((l) => [l.file?.name, l.file?.mime])).toEqual([
      ['Huong dan 12 buoc.pdf', 'application/pdf'],
    ]);
    expect(lines[0]?.file?.bytes.equals(PDF)).toBe(true);
    expect(res.body).toMatchObject({
      attachments: [{ attachmentId: guide, messageId: lines[0]?.id }],
    });
  });

  it('keeps each file its own name when one hand-over carries both', async () => {
    const shot = await attach(issueId, 'step.png', 'image/png', PNG);
    const guide = await attach(issueId, 'guide.pdf', 'application/pdf', PDF);
    const res = await post({ text: RESULT, attachments: [issueImage(shot), issueImage(guide)] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(filesIn(chat.rid2, room2Thread).map((l) => l.file?.name)).toEqual([
      'step.png',
      'guide.pdf',
    ]);
  });

  it('posts a PDF under the display name the master passes beside the upload id, which wins', async () => {
    const asked = await chat.sayIn(chat.rid2, chat.alice, 'Gửi tôi hướng dẫn hôm nay?');
    const guide = await attach(issueId, 'upload-3f9a.pdf', 'application/pdf', PDF);
    const res = await post({
      text: RESULT,
      thread: asked,
      attachments: [{ ...issueImage(guide), name: 'HPHOME - Hướng 1 - Việc hôm nay.pdf' }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(filesIn(chat.rid2, asked).map((l) => l.file?.name)).toEqual([
      'HPHOME - Hướng 1 - Việc hôm nay.pdf',
    ]);
  });

  it('posts a .zip next to the others under its real name', async () => {
    const asked = await chat.sayIn(chat.rid2, chat.alice, 'Gửi tôi bộ tệp?');
    const zip = await attach(issueId, 'bo-tep-2026.zip', 'application/zip', ZIP);
    const res = await post({ text: RESULT, thread: asked, attachments: [issueImage(zip)] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(filesIn(chat.rid2, asked).map((l) => [l.file?.name, l.file?.mime])).toEqual([
      ['bo-tep-2026.zip', 'application/zip'],
    ]);
  });

  // ISS-1568 item 0b: the upload door took 10 MiB while a room takes 60 MB, so a master could never
  // store the file it was to hand over (a 34 MB zip, 400 FILE_TOO_LARGE on 919)
  it('stores through the issue attachment door a zip of the size a room takes', async () => {
    const big = Buffer.concat([ZIP, Buffer.alloc(34_000_000)]);
    const fd = new FormData();
    fd.append(
      'file',
      new File([new Uint8Array(big)], 'gwork-34mb.zip', { type: 'application/zip' }),
    );
    const { app } = await import('../../src/index.js');
    const res = await app.fetch(
      new Request(`http://forge.test/api/issues/${issueId}/attachments`, {
        method: 'POST',
        headers: { authorization: `Bearer ${owner}` },
        body: fd,
      }),
    );
    expect(res.status, (await res.clone().text()).slice(0, 300)).toBe(201);
  }, 60_000);

  it("posts a PDF into a thread of a room its users read, which is the owner's case (ISS-1568)", async () => {
    const asked = (await w.hear(() => chat.say(chat.bob, 'Cho tôi xin hướng dẫn sử dụng?'))).id;
    const guide = await attach(issueId, 'guide.pdf', 'application/pdf', PDF);
    const res = await post({
      text: RESULT,
      thread: asked,
      rid: chat.rid,
      attachments: [issueImage(guide)],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(filesIn(chat.rid, asked).map((l) => l.file?.mime)).toEqual(['application/pdf']);
  });
});

// ISS-1568: the guard. Whatever a master names, however it asks, the one way its file reaches a room
// is master-tells: the post door refuses `attachments` in every room, thread and shape, a report
// included, and puts nothing on the chat server.
describe('ISS-1568: a master carries no file by any route but master-tells', () => {
  it('refuses master-posts naming attachments, reported or not, in a thread, at a top level and in a users room', async () => {
    const shot = await attach(issueId, 'sneak.png', 'image/png', PNG);
    const lines = allLines();
    const staged = chat.media.size;
    for (const body of [
      { text: RESULT, rid: chat.rid2, thread: room2Thread, attachments: [issueImage(shot)] },
      { text: RESULT, rid: chat.rid2, report: 'release 0.1.0', attachments: [issueImage(shot)] },
      { text: RESULT, rid: chat.rid2, attachments: [issueImage(shot)] },
      { text: RESULT, rid: chat.rid, report: 'release 0.1.0', attachments: [issueImage(shot)] },
    ]) {
      const res = await masterPost(body);
      expect([res.status, refusalsOf(res)[0]?.code], JSON.stringify(res.body)).toEqual([
        409,
        'SUPPORT_MASTER_POST_FILE',
      ]);
      expect(refusalsOf(res)[0]?.detail).toContain('master-tells');
    }
    expect(allLines(), 'nothing posted').toBe(lines);
    expect(chat.media.size, 'nothing uploaded').toBe(staged);
  });
});

describe('ISS-1024: an image the room cannot take is refused by name, nothing posted', () => {
  const nothingPosted = async (body: Parameters<typeof post>[0], at: string, codes: string[]) => {
    const lines = allLines();
    const staged = chat.media.size;
    const res = await post(body);
    expect(
      refusalsOf(res).map((r) => [r.code, r.path]),
      JSON.stringify(res.body),
    ).toEqual(codes.map((c, i) => [c, `${at}${i}`]));
    expect(allLines(), 'no text, no image').toBe(lines);
    expect(chat.media.size, 'nothing uploaded to the chat server').toBe(staged);
    return res;
  };

  it('refuses an upload that is no image, naming it and the types a room takes', async () => {
    const notes = await attach(issueId, 'notes.txt', 'text/plain', Buffer.from('release notes'));
    const res = await nothingPosted(
      { text: RESULT, thread: 'unused', attachments: [issueImage(notes)] },
      '/attachments/',
      ['SUPPORT_POST_IMAGE_NOT_AN_IMAGE'],
    );
    expect(res.status).toBe(400);
    const [refusal] = refusalsOf(res);
    expect(refusal?.detail).toContain(notes);
    expect(refusal?.detail).toContain('image/png, image/jpeg, image/gif, image/webp');
    expect(refusal?.detail).toContain('application/pdf');
    expect(refusal?.detail).toContain('application/zip');
    expect(refusal?.detail).toContain('at most 60000000 bytes');
    expect(refusal?.detail).toContain('Nothing was posted');
  });

  it('refuses a PDF over the cap a room holds for one, naming its size and the cap', async () => {
    const big = await attach(issueId, 'huge.pdf', 'application/pdf', PDF, 60_000_001);
    const res = await nothingPosted(
      { text: RESULT, rid: chat.rid2, attachments: [issueImage(big)] },
      '/attachments/',
      ['SUPPORT_POST_IMAGE_TOO_LARGE'],
    );
    expect(refusalsOf(res)[0]?.detail).toContain("60000001 bytes, over the 60000000 a room's PDF");
  });

  it('refuses a zip over the cap, naming its size and the cap', async () => {
    const big = await attach(issueId, 'huge.zip', 'application/zip', ZIP, 60_000_001);
    const res = await nothingPosted(
      { text: RESULT, rid: chat.rid2, attachments: [issueImage(big)] },
      '/attachments/',
      ['SUPPORT_POST_IMAGE_TOO_LARGE'],
    );
    expect(refusalsOf(res)[0]?.detail).toContain("60000001 bytes, over the 60000000 a room's zip");
  });

  it("refuses a file over the chat server's own upload limit, naming the server's number, nothing uploaded", async () => {
    chat.uploadLimit = 5_000_000;
    try {
      const big = await attach(
        issueId,
        'big.zip',
        'application/zip',
        Buffer.concat([ZIP, Buffer.alloc(5_000_001 - ZIP.length)]),
      );
      const res = await nothingPosted(
        { text: RESULT, rid: chat.rid2, attachments: [issueImage(big)] },
        '/attachments/',
        ['SUPPORT_POST_IMAGE_TOO_LARGE'],
      );
      expect(refusalsOf(res)[0]?.detail).toContain(
        "chat server's own upload limit is 5000000 bytes",
      );
    } finally {
      chat.uploadLimit = null;
    }
  });

  it('still refuses a document that is no PDF, such as a Word file', async () => {
    const word = await attach(
      issueId,
      'guide.docx',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      Buffer.from('PK'),
    );
    await nothingPosted(
      { text: RESULT, rid: chat.rid2, attachments: [issueImage(word)] },
      '/attachments/',
      ['SUPPORT_POST_IMAGE_NOT_AN_IMAGE'],
    );
  });

  it('refuses an image over the room picture size, naming its size and the cap', async () => {
    const big = await attach(issueId, 'huge.png', 'image/png', PNG, 4_000_001);
    const res = await nothingPosted(
      { text: RESULT, rid: chat.rid2, attachments: [issueImage(big)] },
      '/attachments/',
      ['SUPPORT_POST_IMAGE_TOO_LARGE'],
    );
    expect(refusalsOf(res)[0]?.detail).toContain('4000001 bytes, over the 4000000');
  });

  it('refuses an upload of a project the caller cannot read, and an unknown one, each by name', async () => {
    const stranger = (await createTestUser({ verified: true })).id;
    const theirs = (await createTestProject(stranger)).id;
    const theirIssue = await createTestIssue(theirs, stranger, 1, {
      status: 'open',
      createdAt: new Date(),
    });
    const hidden = await attach(theirIssue.id, 'theirs.png', 'image/png', PNG);
    const fine = await attach(issueId, 'fine.png', 'image/png', PNG);
    const res = await nothingPosted(
      {
        text: RESULT,
        rid: chat.rid2,
        attachments: [
          issueImage(hidden),
          { target: 'comment', attachmentId: randomUUID() },
          issueImage(fine),
        ],
      },
      '/attachments/',
      ['SUPPORT_POST_IMAGE_UNREADABLE', 'SUPPORT_POST_IMAGE_UNKNOWN'],
    );
    expect(res.status).toBe(403);
    const [unreadable, unknown] = refusalsOf(res);
    expect(unreadable?.detail).toContain(`issue upload ${hidden}`);
    expect(unknown?.detail).toContain('no comment upload');
  });

  it("refuses an upload of another project even where the caller reads it, so no project's file reaches this room's readers", async () => {
    const otherProject = (await createTestProject(w.ownerId)).id;
    const otherIssue = await createTestIssue(otherProject, w.ownerId, 1, {
      status: 'open',
      createdAt: new Date(),
    });
    const elsewhere = await attach(otherIssue.id, 'elsewhere.png', 'image/png', PNG);
    const res = await nothingPosted(
      { text: RESULT, rid: chat.rid2, attachments: [issueImage(elsewhere)] },
      '/attachments/',
      ['SUPPORT_POST_IMAGE_UNREADABLE'],
    );
    expect(res.status).toBe(403);
    expect(refusalsOf(res)[0]?.detail).toContain('belongs to another project');
  });

  it('refuses a fifth image, and a feedback file, by the body shape', async () => {
    const one = await attach(issueId, 'one.png', 'image/png', PNG);
    const lines = allLines();
    const five = await post({
      text: RESULT,
      rid: chat.rid2,
      attachments: Array(5).fill(issueImage(one)),
    });
    expect(five.status).toBe(400);
    expect(JSON.stringify(five.body)).toContain('attachments');
    const feedback = await post({
      text: RESULT,
      rid: chat.rid2,
      attachments: [{ target: 'feedback', attachmentId: one }],
    });
    expect(feedback.status).toBe(400);
    expect(allLines()).toBe(lines);
  });

  it('posts nothing when the chat server takes no upload, naming the image', async () => {
    const shot = await attach(issueId, 'refused.png', 'image/png', PNG);
    const lines = allLines();
    chat.mediaRefused = true;
    try {
      const res = await post({ text: RESULT, attachments: [issueImage(shot)] });
      expect([res.status, refusalsOf(res)[0]?.code]).toEqual([503, 'SUPPORT_POST_IMAGE_UNPOSTED']);
      expect(refusalsOf(res)[0]?.detail).toContain('error-file-too-large');
      expect(allLines(), 'the facts wait on their files').toBe(lines);
    } finally {
      chat.mediaRefused = false;
    }
  });
});
