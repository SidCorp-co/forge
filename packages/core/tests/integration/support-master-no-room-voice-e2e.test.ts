import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { createTestRelease, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';
import { inUntrustedFrame } from '../helpers/untrusted-frame.js';

// @direct-test-of packages/core/src/support/master-technical-tell.ts
// @direct-test-of packages/core/src/support/master-tell.ts
// @direct-test-of packages/core/src/support/master-post.ts
// @direct-test-of packages/core/src/support/routing-routes.ts
// @direct-test-of packages/core/src/support/technical-channel.ts
//
// ISS-1568 (owner, 2026-12-04): no logic exists in which a master answers in a room directly; the flow
// is master -> room agent -> room. On 2026-12-04 the gwork master posted three times in its
// Forge-Communicate thread through `technical-needs` and the room's agent saw none of it. A master's
// need is now handed to that agent as facts (master-tells), its words naming no report are refused
// naming master-tells, and neither puts a line of the master's in the room.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const BABO = {
  name: 'babo',
  persona:
    'You are Babo. You coordinate Forge and delivery for the team: projects, issues, runners and releases.',
  grants: ['read'],
};
const NEED =
  'I need read access to the production logs for the outage you asked about; I recommend a read-only grant for a day.';

const w = new SupportWorld();
let chat: StandInRocketChat;
let slug = '';
let thread = '';

const postWords = (body: unknown) =>
  api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, body);
const need = (body: unknown = { need: 'permission', text: NEED }) =>
  api(w.owner, 'POST', `/api/projects/${w.projectId}/support/technical-needs`, body);
const refusalOf = (res: { body: unknown }) =>
  (res.body as { error?: { refusals?: { code: string; detail: string }[] } }).error?.refusals?.[0];

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Babo',
    config: { serverUrl: chat.serverUrl, role: BABO },
    secrets: { authToken: chat.bot.authToken, userId: chat.bot.userId },
    bindings: [
      {
        projectId: w.projectId,
        role: 'service',
        target: { provider: 'rocketchat', rids: [chat.rid], operations: { scope: 'forge' } },
      },
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  w.rcConnectionId = String((rc.body.connection as { id: string }).id);
  const [b] = await rows<{ id: string }>(
    sql`SELECT id FROM integration_bindings WHERE connection_id = ${w.rcConnectionId}::uuid`,
  );
  const bindingPath = `/api/projects/${w.projectId}/bindings/${String(b?.id)}`;
  await settleOutbox();
  // the project's own thread of the shared room: a message the chat server holds, recorded on the binding
  thread = chat.wroteWhileAway(
    chat.rid,
    chat.alice,
    'Forge-Communicate: this project',
    new Date(),
    { bot: true },
  );
  const got = await api(w.owner, 'GET', bindingPath);
  const document = got.body.document as { target: Record<string, unknown> };
  const put = await api(w.owner, 'PUT', bindingPath, {
    baseRevision: got.body.revision,
    document: {
      ...document,
      target: {
        ...document.target,
        operations: { scope: 'forge', threads: { [chat.rid]: { [slug]: thread } } },
      },
    },
  });
  expect(put.status, JSON.stringify(put.body)).toBe(200);
}, 120_000);

afterAll(() => w.stop());

const linesOfMaster = () => chat.linesIn(chat.rid).filter((l) => l.tmid === thread);

describe("a master's need reaches its owner through the room's agent (ISS-1568)", () => {
  it("hands the thread's agent the need as facts, framed as data, and posts nothing itself", async () => {
    await w.settleWarm();
    const notes: { thread: string; text: string }[] = [];
    w.box.idleTurnsAct = false;
    w.box.model = async (turn) => {
      for (const m of turn.messages)
        if (m.from === 'forge') notes.push({ thread: m.thread, text: m.text });
    };
    try {
      const before = linesOfMaster().length;
      const res = await need();
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({
        tellId: expect.any(String),
        told: false,
        rid: chat.rid,
        thread,
      });
      await expect.poll(() => notes.length, { timeout: 15_000 }).toBe(1);
      expect(notes[0]?.thread).toBe(thread);
      expect(inUntrustedFrame(notes[0]?.text ?? '', NEED)).toBe(true);
      // the teaching outside the frame: one post of its own, and his reply carried back
      expect(notes[0]?.text).toContain('Put it to the owner in this thread yourself, once');
      expect(notes[0]?.text).toContain('carry his reply back to the master yourself');
      // no line of the master's reached the room
      expect(linesOfMaster().length).toBe(before);
      const [told] = await rows<{ tool: string; by: string }>(sql`
        SELECT tool, input->>'tell' AS by FROM support_actions
         WHERE project_id = ${w.projectId}::uuid AND thread = ${thread} AND tool = 'master_tell'`);
      expect(told).toEqual({ tool: 'master_tell', by: w.ownerId });
      const technical = await rows<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM support_actions
         WHERE project_id = ${w.projectId}::uuid AND tool = 'technical'`);
      expect(technical[0]?.n).toBe(0);
    } finally {
      w.box.idleTurnsAct = true;
    }
  }, 120_000);
});

describe("a master's words in a room are refused unless they are a named report (ISS-1568)", () => {
  it('refuses words in the project thread, in a named thread and at the top level, naming master-tells', async () => {
    const before = chat.linesIn(chat.rid).length;
    for (const body of [
      { text: 'Bản sửa đã lên, bạn thử lại giúp nhé.', rid: chat.rid },
      { text: 'Bản sửa đã lên, bạn thử lại giúp nhé.', thread },
      { text: 'Bản sửa đã lên, bạn thử lại giúp nhé.' },
    ]) {
      const res = await postWords(body);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(refusalCodes(res.body as Record<string, unknown>)).toEqual([
        'SUPPORT_MASTER_POST_NOT_A_REPORT',
      ]);
      expect(refusalOf(res)?.detail).toContain('master-tells');
    }
    expect(chat.linesIn(chat.rid).length).toBe(before);
  });

  it('refuses a report no record backs, by name, naming master-tells (probe 201)', async () => {
    const before = chat.linesIn(chat.rid).length;
    for (const report of ['anything', 'release 9.9.9', 'daily review 2020-01-01', 'my words']) {
      const res = await postWords({
        text: 'Bản sửa đã lên, bạn thử lại giúp nhé.',
        rid: chat.rid,
        report,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(refusalCodes(res.body as Record<string, unknown>)).toEqual([
        'SUPPORT_MASTER_POST_NOT_A_REPORT',
      ]);
      expect(refusalOf(res)?.detail).toContain('master-tells');
      expect(refusalOf(res)?.detail).toContain(report);
    }
    expect(chat.linesIn(chat.rid).length).toBe(before);
  });

  it('still posts a report a record backs: the daily review that fired that day, a release of the project', async () => {
    await db.execute(sql`
      WITH s AS (
        INSERT INTO schedules (project_id, name, cron, kind, owner_id)
        VALUES (${w.projectId}, 'Daily review', '0 8 * * *', 'daily_review', ${w.ownerId}) RETURNING id)
      INSERT INTO schedule_runs (schedule_id, project_id, trigger, status, started_at, finished_at)
      SELECT s.id, ${w.projectId}, 'scheduled', 'success', '2026-12-04T08:00:00Z', '2026-12-04T08:01:00Z' FROM s`);
    const daily = await postWords({
      text: 'Hôm nay: 3 việc lên dev.',
      rid: chat.rid,
      report: 'daily review 2026-12-04',
    });
    expect(daily.status, JSON.stringify(daily.body)).toBe(201);
    expect(daily.body).toMatchObject({ rid: chat.rid, thread });
    await createTestRelease(w.projectId, '0.5.0', [], new Date());
    const release = await postWords({
      text: 'Bản 0.5.0 đã kiểm tra.',
      rid: chat.rid,
      report: 'release 0.5.0',
    });
    expect(release.status, JSON.stringify(release.body)).toBe(201);
  });
});

describe('a need whose technical thread is in a room the master voices (FB-1743, FB-1789)', () => {
  it('names technical-needs, the thread and room ready to send and master-secret-links, and the post it names takes the permission wording', async () => {
    const [b] = await rows<{ id: string }>(
      sql`SELECT id FROM integration_bindings WHERE connection_id = ${w.rcConnectionId}::uuid`,
    );
    const bindingPath = `/api/projects/${w.projectId}/bindings/${String(b?.id)}`;
    const got = await api(w.owner, 'GET', bindingPath);
    const document = got.body.document as { target: Record<string, unknown> };
    const put = await api(w.owner, 'PUT', bindingPath, {
      baseRevision: got.body.revision,
      document: { ...document, target: { ...document.target, masterVoice: { projects: [slug] } } },
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const res = await need();
    expect(refusalCodes(res.body as Record<string, unknown>)).toEqual(['SUPPORT_RELAY_CLOSED']);
    const said = refusalOf(res)?.detail ?? '';
    expect(said).toContain('`technical-needs` is closed there');
    expect(said).not.toContain('master-tells');
    expect(said).toContain(`rid: "${chat.rid}", thread: "${thread}"`);
    expect(said).toContain(`/api/projects/${w.projectId}/support/master-secret-links`);
    const before = linesOfMaster().length;
    const posted = await postWords({
      rid: chat.rid,
      thread,
      text: 'Em chờ anh cấp quyền đọc log production cho sự cố hôm nay ạ.',
      matter: 'quyền đọc log production',
    });
    expect(posted.status, JSON.stringify(posted.body)).toBe(201);
    expect(linesOfMaster().length).toBe(before + 1);
  });
});
