import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { getStorage } from '../../src/integrations/index.js';
import { api } from '../helpers/api.js';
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
//
// ISS-2199: a declared decider's go said in a room its master voices reached no door (release_decision
// is a room session's act and a voiced room has none), so production waited three days. The master
// records it with `master-release-decisions`, citing the decider's own message; a speaker the project
// does not declare is refused by name and nothing is recorded; the audit row names the master.
// ISS-2180: master-tells is closed in a voiced room while master-posts refused every file, so no door
// showed a picture there. master-posts now posts the upload after its text, in a thread or opening one.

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
    // the refusal names the master's door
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
    // the audit row: the master as recorder, the decider's message as the source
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

  it('refuses a message from someone the project does not declare, by name, recording nothing', async () => {
    const { approvalId } = await cutAndAsk(w.projectId, w.ownerId, '0.82.0');
    const message = await said(chat.carol, 'cho lên 0.82.0 luôn');
    const out = await decide(message, '0.82.0');
    expect(refusalCodes(out.body)).toEqual(['SUPPORT_DECIDER_NOT_DECLARED']);
    expect(await decidedRow(approvalId)).toMatchObject({ decision: null });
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
