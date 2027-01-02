import { ROOM_DOCUMENT_CAPS } from '@forge/contracts/support';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { WORKSPACE_TOKEN_NAME_PREFIX } from '../../src/credentials/pat-format.js';
import { db } from '../../src/db/client.js';
import { app } from '../../src/index.js';
import { roomAsksLine } from '../../src/masters/owed-room-asks.js';
import { pushedContextOf } from '../../src/support/master-voice-push.js';
import { api } from '../helpers/api.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestRunSession,
  rows,
} from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/file-read.ts
// @direct-test-of packages/core/src/support/master-thread-read.ts
// @direct-test-of packages/core/src/support/master-thread-files.ts
// @direct-test-of packages/core/src/support/master-context.ts
// @direct-test-of packages/core/src/support/master-voice-push.ts
// @direct-test-of packages/core/src/masters/owed-room-asks.ts
// @direct-test-of packages/core/src/support/images.ts
// @direct-test-of packages/core/src/support/master-seat.ts
// @direct-test-of packages/core/src/integrations/rocketchat/attachment-fetch.ts
// ISS-2288 c123 (FB-1606, FB-1819): a voiced master lists and opens any file a member posts, not only pictures.

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const MIN = 60_000;
const HTML = Buffer.from('<!doctype html><html><body><h1>Mockup 37</h1></body></html>\n');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << >>\n%%EOF\n');

async function recorded(id: string): Promise<string> {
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
    .toBeGreaterThan(0);
  const [{ thread } = { thread: '' }] = await rows<{ thread: string }>(
    sql`SELECT thread FROM support_actions WHERE kind = 'message_in' AND external_id = ${id} LIMIT 1`,
  );
  return thread;
}

const fileDoor = (thread: string, q: string) =>
  `/api/projects/${w.projectId}/support/master-posts/threads/${thread}/files?${q}`;

async function openFile(thread: string, q: string) {
  const res = await app.fetch(
    new Request(`http://forge.test${fileDoor(thread, q)}`, {
      headers: { authorization: `Bearer ${w.owner}` },
    }),
  );
  const bytes = Buffer.from(await res.arrayBuffer());
  const json = res.status >= 400;
  return {
    status: res.status,
    bytes,
    headers: res.headers,
    body: json ? (JSON.parse(bytes.toString('utf8')) as Record<string, unknown>) : null,
  };
}

const readOf = (thread: string, message: string, n: number | string) =>
  `forge-runner api 'projects/<projectId>/support/master-posts/threads/${thread}/files?rid=${chat.rid}&message=${message}&n=${n}' > <path>`;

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

describe('a master opens any file a member posts in a room it voices', () => {
  it('names an HTML file and a PDF in the thread read, the context read and the pass line, and hands each over whole', async () => {
    const posted = await chat.sayWithImages(chat.alice, 'mockup 37 và đặc tả', [
      { name: 'mockup-37.html', mime: 'text/html', bytes: HTML },
      { name: 'spec.pdf', mime: 'application/pdf', bytes: PDF },
    ]);
    const thread = await recorded(posted.id);
    const files = [
      { n: 1, name: 'mockup-37.html', mime: 'text/html', read: readOf(thread, posted.id, 1) },
      { n: 2, name: 'spec.pdf', mime: 'application/pdf', read: readOf(thread, posted.id, 2) },
    ];

    const read = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/master-posts/threads/${thread}?rid=${chat.rid}`,
    );
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const post = (read.body.posts as { message?: string; files?: unknown }[]).find(
      (p) => p.message === posted.id,
    );
    expect(post?.files).toEqual(files);

    const context = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/context?rid=${chat.rid}&thread=${thread}`,
    );
    expect(context.status, JSON.stringify(context.body)).toBe(200);
    expect(context.body.posted).toMatchObject(
      files.map((f) => ({ ...f, kind: 'file', message: posted.id })),
    );

    const pushed = await pushedContextOf(w.projectId, chat.rid, thread);
    const line = roomAsksLine([
      {
        id: 'a1',
        rid: chat.rid,
        thread,
        question: 'xem giúp file',
        sinceMs: MIN,
        heard: { author: 'alice', messageId: posted.id, edit: false, pushed },
      },
    ]);
    expect(line).toContain('mockup-37.html (text/html, n=1); spec.pdf (application/pdf, n=2)');
    expect(line).toContain(readOf(thread, posted.id, '<n>'));

    for (const [n, bytes, name] of [
      [1, HTML, 'mockup-37.html'],
      [2, PDF, 'spec.pdf'],
    ] as const) {
      const got = await openFile(thread, `rid=${chat.rid}&message=${posted.id}&n=${n}`);
      expect(got.status, JSON.stringify(got.body)).toBe(200);
      expect(got.bytes.equals(bytes)).toBe(true);
      expect(got.headers.get('content-disposition')).toContain(`attachment; filename="${name}"`);
    }
  });

  it('hands over a 41 MB .mov posted with no text, the same bytes the member posted', async () => {
    const MOV = Buffer.alloc(41_000_000, 7);
    MOV.write('ftypqt  ', 4);
    const posted = await chat.sayWithImages(chat.alice, '', [
      { name: 'demo.mov', mime: 'video/quicktime', bytes: MOV },
    ]);
    const thread = await recorded(posted.id);
    const read = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/master-posts/threads/${thread}?rid=${chat.rid}`,
    );
    const post = (read.body.posts as { message?: string; files?: unknown }[]).find(
      (p) => p.message === posted.id,
    );
    expect(post?.files).toEqual([
      { n: 1, name: 'demo.mov', mime: 'video/quicktime', read: readOf(thread, posted.id, 1) },
    ]);
    const got = await openFile(thread, `rid=${chat.rid}&message=${posted.id}&n=1`);
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    expect(got.bytes.byteLength).toBe(MOV.byteLength);
    expect(got.bytes.equals(MOV)).toBe(true);
  });

  it('refuses by name a file past the room document cap, one gone from the chat server, a place past the files, another thread and a room it cannot reach', async () => {
    const posted = await chat.sayWithImages(chat.alice, 'hai tệp lớn', [
      {
        name: 'huge.zip',
        mime: 'application/zip',
        bytes: Buffer.alloc(ROOM_DOCUMENT_CAPS.bytes + 1),
      },
      { name: 'gone.pdf', mime: 'application/pdf', bytes: PDF, status: 404 },
    ]);
    const thread = await recorded(posted.id);
    const at = (n: number) => `rid=${chat.rid}&message=${posted.id}&n=${n}`;

    const huge = await openFile(thread, at(1));
    expect(refusalCodes(huge.body)).toEqual(['SUPPORT_FILE_TOO_LARGE']);
    expect(JSON.stringify(huge.body)).toContain(
      `over the ${ROOM_DOCUMENT_CAPS.bytes} bytes Forge keeps for a room document`,
    );
    expect(refusalCodes((await openFile(thread, at(2))).body)).toEqual(['SUPPORT_FILE_GONE']);
    const past = await openFile(thread, at(3));
    expect(refusalCodes(past.body)).toEqual(['SUPPORT_FILE_UNKNOWN']);
    expect(JSON.stringify(past.body)).toContain('n is 1..2');

    const other = await recorded(await chat.say(chat.alice, 'một chủ đề khác'));
    expect(refusalCodes((await openFile(other, at(1))).body)).toEqual(['SUPPORT_MESSAGE_UNKNOWN']);
    const room = await openFile(thread, `rid=NoSuchRoom1&message=${posted.id}&n=1`);
    expect(refusalCodes(room.body)).toContain('SUPPORT_ROOM_UNKNOWN');
  });

  it('the picture read of a message holding only files names where they are listed (FB-1819)', async () => {
    const posted = await chat.sayWithImages(chat.alice, 'mockup 35', [
      { name: 'mockup-35.html', mime: 'text/html', bytes: HTML },
    ]);
    const thread = await recorded(posted.id);
    const pictures = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/master-posts/threads/${thread}/images?rid=${chat.rid}&message=${posted.id}&n=1`,
    );
    expect(refusalCodes(pictures.body)).toEqual(['SUPPORT_IMAGE_UNKNOWN']);
    const said =
      (pictures.body.error as { refusals: { detail: string }[] }).refusals[0]?.detail ?? '';
    expect(said).toContain('mockup-35.html (text/html, n=1)');
    expect(said).toContain(readOf(thread, posted.id, '<n>'));
    expect(said).not.toContain('any other attachment is not');

    // ISS-2288 c176: the carry call the refusal names, followed as written, stores the same bytes
    const carry = said.match(
      /forge-runner api (projects\/\S+\/support\/master-carries) -X POST -d '([^']+)'/,
    );
    expect(carry, said).not.toBeNull();
    const issue = await createTestIssue(w.projectId, w.ownerId, 176, {
      status: 'open',
      createdAt: new Date(),
    });
    const body = JSON.parse(String(carry?.[2]).replace('<FB-n or ISS-n>', issue.key));
    const carried = await api(
      w.owner,
      'POST',
      `/api/${String(carry?.[1]).replace('<projectId>', w.projectId)}`,
      body,
    );
    expect(carried.status, JSON.stringify(carried.body)).toBeLessThan(300);
    const held = await rows<{ name: string; size: number }>(
      sql`SELECT name, size FROM issue_attachments WHERE issue_id = ${issue.id}::uuid`,
    );
    expect(held).toEqual([{ name: 'mockup-35.html', size: HTML.byteLength }]);

    // the thread read names the same carry call beside the files it lists
    const read = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/master-posts/threads/${thread}?rid=${chat.rid}`,
    );
    const post = (read.body.posts as { message?: string; carry?: string }[]).find(
      (p) => p.message === posted.id,
    );
    expect(post?.carry).toBe(carry?.[0]);
  });
});

describe('ISS-2288 c140 (FB-1774): a master finds the room picture read', () => {
  it('from the session door’s refusal, the thread read and the card page', async () => {
    const posted = await chat.sayWithImages(chat.alice, 'lỗi ở màn hình này', [
      { name: 'loi.png', mime: 'image/png', bytes: PNG },
    ]);
    const thread = await recorded(posted.id);
    const door = `GET /api/projects/${w.projectId}/support/master-posts/threads/${thread}/images?rid=${chat.rid}&message=${posted.id}&n=1`;

    const session = await api(
      w.owner,
      'POST',
      `/api/projects/${w.projectId}/support/session/images`,
      {
        message: posted.id,
        n: 1,
      },
    );
    expect(refusalCodes(session.body)).toContain('SUPPORT_NOT_THE_ROOM_SESSION');
    const said =
      (session.body.error as { refusals: { code: string; detail: string }[] }).refusals.find(
        (r) => r.code === 'SUPPORT_NOT_THE_ROOM_SESSION',
      )?.detail ?? '';
    expect(said.indexOf(door), said).toBeGreaterThanOrEqual(0);
    expect(said.indexOf(door)).toBeLessThan(200);

    const read = await api(
      w.owner,
      'GET',
      `/api/projects/${w.projectId}/support/master-posts/threads/${thread}?rid=${chat.rid}`,
    );
    const post = (read.body.posts as { message?: string; images?: { read: string }[] }[]).find(
      (p) => p.message === posted.id,
    );
    expect(post?.images?.[0]?.read).toBe(
      `forge-runner api 'projects/<projectId>/support/master-posts/threads/${thread}/images?rid=${chat.rid}&message=${posted.id}&n=1'`,
    );

    const opened = await api(w.owner, 'GET', door.slice('GET '.length));
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(Buffer.from(String(opened.body.dataBase64), 'base64').equals(PNG)).toBe(true);

    const card = await app.fetch(
      new Request(
        `http://forge.test/api/guides/doors.md?door=${encodeURIComponent('GET /api/projects/:id/support/master-posts/threads/:thread/images')}`,
      ),
    );
    expect(card.status).toBe(200);
    expect(await card.text()).toContain('support.image serves the room’s own session');
  });
});

describe('ISS-2402 c15 (FB-1861): a run reads what its leased issue links', () => {
  it('hands the linked thread and its picture to the run, and refuses a thread it does not link', async () => {
    const posted = await chat.sayWithImages(chat.alice, 'kiosk bị lệch', [
      { name: 'kiosk.png', mime: 'image/png', bytes: PNG },
    ]);
    const thread = await recorded(posted.id);
    const other = await recorded(await chat.say(chat.alice, 'chuyện khác'));
    const device = await createTestDevice(w.ownerId);
    await bindTestRunner(w.projectId, device);
    const box = (
      await mintPat({
        userId: w.ownerId,
        name: `${WORKSPACE_TOKEN_NAME_PREFIX}${device}:${w.projectId}`,
        scopes: ['read', 'write'],
        permissions: ['*'],
        projectIds: [w.projectId],
        onBehalfOf: w.ownerId,
        deviceId: device,
      })
    ).plaintext;
    const issue = await createTestIssue(w.projectId, w.ownerId, 46, {
      status: 'in_progress',
      createdAt: new Date(),
    });
    await db.execute(
      sql`UPDATE issues SET description = ${`Ảnh kiosk ở thread ${thread}.`} WHERE id = ${issue.id}::uuid`,
    );
    const run = await createTestRunSession(w.projectId, device, new Date(), null);
    await db.execute(sql`
      INSERT INTO issue_leases (project_id, issue_key, device_id, session_id, run_id)
      SELECT ${w.projectId}::uuid, 'ISS-46', ${device}::uuid, s.id, s.pipeline_run_id
        FROM agent_sessions s WHERE s.pipeline_run_id = ${run}::uuid`);
    const base = `/api/projects/${w.projectId}/support/master-posts/threads`;
    const get = (path: string, named: boolean) =>
      api(box, 'GET', path, undefined, named ? { 'x-forge-run': run } : {});

    const read = await get(`${base}/${thread}?rid=${chat.rid}`, true);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const picture = await get(
      `${base}/${thread}/images?rid=${chat.rid}&message=${posted.id}&n=1`,
      true,
    );
    expect(picture.status, JSON.stringify(picture.body)).toBe(200);

    const unlinked = await get(`${base}/${other}?rid=${chat.rid}`, true);
    expect(refusalCodes(unlinked.body)).toEqual(['SUPPORT_MASTER_SEAT_REQUIRED']);
    expect(JSON.stringify(unlinked.body)).toContain(`links thread ${other}`);
    const unnamed = await get(`${base}/${thread}?rid=${chat.rid}`, false);
    expect(refusalCodes(unnamed.body)).toEqual(['SUPPORT_MASTER_SEAT_REQUIRED']);
    await db.execute(sql`DELETE FROM issue_leases WHERE issue_key = 'ISS-46'`);
    const unleased = await get(`${base}/${thread}?rid=${chat.rid}`, true);
    expect(refusalCodes(unleased.body)).toEqual(['SUPPORT_MASTER_SEAT_REQUIRED']);
  });
});

// ISS-2288 c26: the judge's box token was refused SUPPORT_MASTER_SEAT_REQUIRED reading promise 0cb34d2d, a row its room's actions read already serves it.
describe('ISS-2288 c26: a promise is read by any reader of its project', () => {
  it('hands a box token the promise and the open list, and still refuses it the move', async () => {
    const thread = await recorded(await chat.say(chat.alice, 'báo kết quả apply:true'));
    const device = await createTestDevice(w.ownerId);
    await bindTestRunner(w.projectId, device);
    const box = (
      await mintPat({
        userId: w.ownerId,
        name: `${WORKSPACE_TOKEN_NAME_PREFIX}${device}:${w.projectId}`,
        scopes: ['read', 'write'],
        permissions: ['*'],
        projectIds: [w.projectId],
        onBehalfOf: w.ownerId,
        deviceId: device,
      })
    ).plaintext;
    const [made] = await rows<{ id: string }>(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input)
      SELECT id, project_id, ${thread}, 'routed', 'session', 'master_promise',
             ${JSON.stringify({ what: 'report the apply:true check', dueAt: new Date(Date.now() + MIN).toISOString() })}::jsonb
        FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${w.projectId}::uuid
      RETURNING id`);
    const door = `/api/projects/${w.projectId}/support/master-promises`;
    const one = await api(box, 'GET', `${door}/${made?.id}`);
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(one.body).toMatchObject({ id: made?.id, state: 'open', chargedTo: { id: w.projectId } });
    const open = await api(box, 'GET', door);
    expect(open.status, JSON.stringify(open.body)).toBe(200);
    const move = await api(box, 'POST', `${door}/${made?.id}`, { reason: 'not ours' });
    expect(refusalCodes(move.body)).toEqual(['SUPPORT_MASTER_SEAT_REQUIRED']);
  });
});
