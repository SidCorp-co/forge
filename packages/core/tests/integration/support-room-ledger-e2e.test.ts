import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { closesRefusal, roomPromisesOwed } from '../../src/support/master-promise.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { roomById } from '../../src/support/store.js';
import { api } from '../helpers/api.js';
import { addProjectMember, bindTestRunner, createTestProject, rows } from '../helpers/factories.js';
import { bindOps, recordThreads } from '../helpers/ops-room-binding.js';
import { placeMessage } from '../helpers/placed-message.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-promise.ts
// @direct-test-of packages/core/src/support/master-settle.ts
// @direct-test-of packages/core/src/support/master-ledger-routes.ts
// @direct-test-of packages/core/src/support/thread-answer.ts
// @direct-test-of packages/core/src/support/master-ledger-cards.ts
// @direct-test-of packages/core/src/support/master-promise-read.ts
// @direct-test-of packages/core/drizzle/migrations/0810_a_promise_is_charged_to_the_voice_that_made_it_and_a_master_settles_what_was_answered_without_a_post.sql
// ISS-2288 c26, c27 (ISS-2207 c5), c43, c45: a promise is charged to the voice that made it and a master can hand it on
// or release it; a master settles owed messages already answered in their thread with no post, a person reopens it.

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let epod = '';
let mail = '';
let epodRoom = '';
const THREAD_EPOD = 'EPODthread0000001';
const THREAD_MAIL = 'MAILthread0000001';
const MIN = 60_000;
const now = Date.now();
let seq = 0;

const slugOf = async (id: string) =>
  String(
    (await rows<{ slug: string }>(sql`SELECT slug FROM projects WHERE id = ${id}::uuid`))[0]?.slug,
  );

async function message(o: {
  roomId: string;
  projectId: string;
  thread: string;
  text: string;
  voiced: string[];
  min: number;
  placeOn?: string[];
}): Promise<string> {
  seq += 1;
  const [row] = await rows<{ id: string }>(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
    VALUES (${o.roomId}::uuid, ${o.projectId}::uuid, ${o.thread}, 'message_in', 'member', 'u-owner', 'owner',
            ${JSON.stringify({ text: o.text })}::jsonb,
            ${JSON.stringify({ voiced: { projects: o.voiced, basis: 'placed' }, receiver: { state: 'placed', attempt: 1 } })}::jsonb,
            ${`ext-${seq}`}, ${new Date(now - o.min * MIN).toISOString()}::timestamptz, ${new Date(now - o.min * MIN).toISOString()}::timestamptz)
    RETURNING id`);
  const id = String(row?.id);
  await placeMessage(id, o.placeOn ?? o.voiced, { kind: 'wait', state: 'open' });
  return id;
}

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  epod = w.projectId;
  const [org] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${epod}::uuid`,
  );
  mail = (await createTestProject(w.ownerId, { orgId: String(org?.org_id), name: 'Sidcorp Mail' }))
    .id;
  await addProjectMember(mail, w.ownerId, 'owner');
  await bindTestRunner(mail, w.box.deviceId);
  const binding = await bindOps(w, chat, epod, chat.rid3);
  const threads = {
    [await slugOf(epod)]: THREAD_EPOD,
    [await slugOf(mail)]: THREAD_MAIL,
  };
  await recordThreads(w, chat, epod, binding, threads);
  [{ id: epodRoom } = { id: '' }] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid3} AND project_id = ${epod}::uuid`,
  );
}, 240_000);

afterAll(() => w.stop());

const MIGRATION = new URL(
  '../../drizzle/migrations/0810_a_promise_is_charged_to_the_voice_that_made_it_and_a_master_settles_what_was_answered_without_a_post.sql',
  import.meta.url,
);
async function backfill(): Promise<void> {
  const statement = readFileSync(MIGRATION, 'utf8')
    .split('--> statement-breakpoint')
    .find((s) => s.includes('UPDATE "support_actions"'));
  if (!statement) throw new Error('0810 holds no promise backfill');
  await db.execute(sql.raw(statement));
}

/** A promise as a master post recorded it before ISS-2207 wrote `for` on it: filed under epod's room record. */
async function legacyPromise(thread: string, madeBy: string, what: string): Promise<string> {
  const [p] = await rows<{ id: string }>(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
    VALUES (${epodRoom}::uuid, ${epod}::uuid, ${thread}, 'routed', 'session', 'master_promise',
            ${JSON.stringify({ what, by: w.ownerId, voice: 'master', dueAt: new Date(now - 3_600_000).toISOString() })}::jsonb,
            ${new Date(now - 5 * 3_600_000).toISOString()}::timestamptz)
    RETURNING id`);
  const id = String(p?.id);
  seq += 1;
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, external_id, created_at)
    VALUES (${epodRoom}::uuid, ${epod}::uuid, ${thread}, 'routed', 'session', 'master_post',
            ${JSON.stringify({ text: 'Mình sẽ báo lại', by: w.ownerId, voice: 'master', promise: id, ...(madeBy === epod ? {} : { for: madeBy }) })}::jsonb,
            ${`post-${seq}`}, ${new Date(now - 5 * 3_600_000).toISOString()}::timestamptz)`);
  return id;
}

const owedIds = async (projectId: string) => (await roomPromisesOwed(projectId)).map((p) => p.id);

describe('ISS-2288 c27, ISS-2207 c5: a promise is charged to the master whose voice made it, not the thread it sits in', () => {
  it('a promise mail made in epod’s thread is owed by mail and closable by it, once 0810 wrote its voice on it', async () => {
    const id = await legacyPromise(THREAD_EPOD, mail, 'mail’s check, promised in epod’s thread');
    const before = await owedIds(epod);
    // red before: the read charged a promise with no `for` to the project its thread maps to (epod), so mail's
    // master never saw it and its `closes` was refused SUPPORT_PROMISE_UNKNOWN
    await backfill();
    const [row] = await rows<{ charged: string }>(
      sql`SELECT COALESCE(input->>'for', project_id::text) AS charged FROM support_actions WHERE id = ${id}::uuid`,
    );
    expect(row?.charged, `promise ${id} is charged to project ${row?.charged}, not to mail`).toBe(
      mail,
    );
    expect(before, 'before the backfill the row named no voice').toContain(id);
    expect(await owedIds(epod)).not.toContain(id);
    expect(await owedIds(mail)).toContain(id);
    const room = await roomById(epodRoom);
    if (!room) throw new Error('no room');
    expect(await closesRefusal(room, THREAD_EPOD, id, mail)).toBeNull();
    expect(JSON.stringify(await closesRefusal(room, THREAD_EPOD, id, epod))).toContain(
      'SUPPORT_PROMISE_UNKNOWN',
    );
  });

  it('a promise epod made in mail’s thread stays epod’s: the thread it sits in charges no one', async () => {
    const id = await legacyPromise(THREAD_MAIL, epod, 'epod’s own promise in mail’s thread');
    await backfill();
    expect(await owedIds(epod)).toContain(id);
    expect(await owedIds(mail)).not.toContain(id);
  });
});

describe('ISS-2288 c26 (ISS-2121): the master a promise is charged to hands it on or releases it', () => {
  const door = (project: string, id: string) =>
    `/api/projects/${project}/support/master-promises/${id}`;

  it('refuses another project, moves it to the named project, then that project releases it', async () => {
    const id = await legacyPromise(THREAD_MAIL, epod, 'charged to epod by mistake');
    await backfill();
    const notYours = await api(w.owner, 'POST', door(mail, id), { reason: 'not mine to move' });
    expect(notYours.status, JSON.stringify(notYours.body)).toBe(403);
    expect(JSON.stringify(notYours.body)).toContain('SUPPORT_PROMISE_NOT_YOURS');
    const nowhere = await api(w.owner, 'POST', door(epod, id), {
      to: 'no-such-project',
      reason: 'wrong target',
    });
    expect(JSON.stringify(nowhere.body)).toContain('SUPPORT_PROMISE_TARGET_UNKNOWN');
    expect(await owedIds(epod), 'a refusal changes nothing').toContain(id);

    const moved = await api(w.owner, 'POST', door(epod, id), {
      to: await slugOf(mail),
      reason: 'the check is mail’s, made in its thread',
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await owedIds(epod)).not.toContain(id);
    expect(await owedIds(mail)).toContain(id);
    const [kept] = await rows<{ moves: unknown }>(
      sql`SELECT output->'moves' AS moves FROM support_actions WHERE id = ${id}::uuid`,
    );
    expect(JSON.stringify(kept?.moves)).toContain('the check is mail’s');

    const released = await api(w.owner, 'POST', door(mail, id), {
      reason: 'the person withdrew the ask',
    });
    expect(released.status, JSON.stringify(released.body)).toBe(200);
    expect(await owedIds(mail)).not.toContain(id);
    const room = await roomById(epodRoom);
    if (!room) throw new Error('no room');
    expect(JSON.stringify(await closesRefusal(room, THREAD_MAIL, id, mail))).toContain(
      'SUPPORT_PROMISE_CLOSED',
    );
    const again = await api(w.owner, 'POST', door(mail, id), { reason: 'twice' });
    expect(JSON.stringify(again.body)).toContain('SUPPORT_PROMISE_CLOSED');
    expect(JSON.stringify(again.body)).toContain(`GET ${door(mail, id)}`);
  });

  // the short verdict on c26: whether the promise sat with the project it was moved to could not be read
  // from the project that moved it, once it had left that project's open list
  it('reads one promise from any project it was charged to: where it went, and how it closed', async () => {
    const id = await legacyPromise(THREAD_MAIL, epod, 'the apply:true check, charged to epod');
    await backfill();
    const moved = await api(w.owner, 'POST', door(epod, id), {
      to: await slugOf(mail),
      reason: 'mail’s contract, made in its thread',
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const [org] = await rows<{ org_id: string }>(
      sql`SELECT org_id FROM projects WHERE id = ${epod}::uuid`,
    );
    const third = (
      await createTestProject(w.ownerId, { orgId: String(org?.org_id), name: 'Third desk' })
    ).id;
    await addProjectMember(third, w.ownerId, 'owner');

    const fromEpod = await api(w.owner, 'GET', door(epod, id));
    expect(fromEpod.status, JSON.stringify(fromEpod.body)).toBe(200);
    expect(fromEpod.body).toMatchObject({
      id,
      state: 'open',
      recordedOn: { id: epod },
      chargedTo: { id: mail, slug: await slugOf(mail) },
      moves: [{ from: epod, to: mail, reason: 'mail’s contract, made in its thread' }],
    });
    const stranger = await api(w.owner, 'GET', door(third, id));
    expect(stranger.status, JSON.stringify(stranger.body)).not.toBe(200);
    expect(JSON.stringify(stranger.body)).toContain('SUPPORT_PROMISE_UNKNOWN');

    await api(w.owner, 'POST', door(mail, id), { reason: 'gwork’s master checked it on dev' });
    const closed = await api(w.owner, 'GET', door(epod, id));
    expect(closed.body).toMatchObject({
      state: 'released',
      chargedTo: { id: mail },
      released: { from: mail, reason: 'gwork’s master checked it on dev' },
    });
  });
});

/** Another agent of the room answers in the thread: a bot's message the record holds, settling nothing by itself. */
async function otherAgentAnswer(thread: string, min: number): Promise<string> {
  seq += 1;
  const ext = `roto-${seq}`;
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, created_at)
    VALUES (${epodRoom}::uuid, ${epod}::uuid, ${thread}, 'message_in', 'member', 'u-roto', 'roto',
            ${JSON.stringify({ text: 'Đã trả lời: bản 1.143.0 đã lên', bot: true })}::jsonb, '{}'::jsonb,
            ${ext}, ${new Date(now - min * MIN).toISOString()}::timestamptz)`);
  return ext;
}

describe('ISS-2288 c43, c45 (ISS-2236): a master settles owed messages already answered in their thread, with no post', () => {
  const T = 'SETTLEthread00001';
  const settles = (project: string) =>
    api(
      w.owner,
      'GET',
      `/api/projects/${project}/support/master-settles?rid=${chat.rid3}&thread=${T}`,
    );

  it('settles the named messages, posts nothing, shows the settle on the thread, and a person reopens it', async () => {
    const ids: string[] = [];
    for (const [i, min] of [40, 35, 30].entries()) {
      ids.push(
        await message({
          roomId: epodRoom,
          projectId: mail,
          thread: T,
          text: `sidchat ask ${i + 1}`,
          voiced: [mail],
          min,
        }),
      );
    }
    const answer = await otherAgentAnswer(T, 20);
    const owedNow = async () =>
      (await roomMessagesOwed(mail)).filter((m) => m.thread === T).map((m) => m.id);
    // the sidchat 51 case: answered by another agent later in the thread, yet owed until a post names each
    expect((await owedNow()).sort()).toEqual([...ids].sort());

    const lines = chat.lines.length;
    const refusedOther = await api(
      w.owner,
      'POST',
      `/api/projects/${epod}/support/master-settles`,
      {
        rid: chat.rid3,
        thread: T,
        messages: [ids[0]],
        answer,
        reason: 'roto answered it',
      },
    );
    expect(JSON.stringify(refusedOther.body)).toContain('SUPPORT_MASTER_SETTLE_NOT_OWED');
    const refusedAnswer = await api(
      w.owner,
      'POST',
      `/api/projects/${mail}/support/master-settles`,
      {
        rid: chat.rid3,
        thread: T,
        messages: [ids[0]],
        answer: 'NoSuchMessage01',
        reason: 'roto answered it',
      },
    );
    expect(JSON.stringify(refusedAnswer.body)).toContain('SUPPORT_MASTER_SETTLE_ANSWER_UNKNOWN');
    expect(
      ((await settles(mail)).body.settles as unknown[]).length,
      'a refusal writes nothing',
    ).toBe(0);

    const settled = await api(w.owner, 'POST', `/api/projects/${mail}/support/master-settles`, {
      rid: chat.rid3,
      thread: T,
      messages: [ids[0], ids[1]],
      answer,
      reason: 'roto answered both at 10:42 with the release check',
    });
    expect(settled.status, JSON.stringify(settled.body)).toBe(201);
    expect(settled.body.settled).toEqual([ids[0], ids[1]]);
    expect(settled.body.stillOwed).toEqual([ids[2]]);
    expect(await owedNow()).toEqual([ids[2]]);
    expect(chat.lines.length, 'nothing was posted in the room').toBe(lines);

    const shown = (await settles(mail)).body.settles as {
      id: string;
      messages: string[];
      answer: string;
      reason: string;
      by: string;
      reopened: unknown;
    }[];
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({
      messages: [ids[0], ids[1]],
      answer,
      reason: 'roto answered both at 10:42 with the release check',
      by: w.ownerId,
      reopened: null,
    });

    const reopened = await api(
      w.owner,
      'POST',
      `/api/projects/${mail}/support/master-settles/${shown[0]?.id}/reopen`,
      { reason: 'roto’s answer was about another build' },
    );
    expect(reopened.status, JSON.stringify(reopened.body)).toBe(200);
    expect((await owedNow()).sort()).toEqual([...ids].sort());
    const after = (await settles(mail)).body.settles as { reopened: { reason: string } | null }[];
    expect(after[0]?.reopened?.reason).toBe('roto’s answer was about another build');
    const twice = await api(
      w.owner,
      'POST',
      `/api/projects/${mail}/support/master-settles/${shown[0]?.id}/reopen`,
      { reason: 'again' },
    );
    expect(JSON.stringify(twice.body)).toContain('SUPPORT_MASTER_SETTLE_UNKNOWN');
  });

  it('settles against the project’s own earlier post that named nothing (FB-1416)', async () => {
    const T2 = 'SETTLEthread00002';
    const id = await message({
      roomId: epodRoom,
      projectId: mail,
      thread: T2,
      text: 'is the mail fix live?',
      voiced: [mail],
      min: 30,
    });
    seq += 1;
    const own = `own-${seq}`;
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, external_id, created_at)
      VALUES (${epodRoom}::uuid, ${epod}::uuid, ${T2}, 'routed', 'session', 'master_post',
              ${JSON.stringify({ text: 'Đã lên 1.31.1', by: w.ownerId, for: mail })}::jsonb, ${own},
              ${new Date(now - 20 * MIN).toISOString()}::timestamptz)`);
    // ISS-2288 c112 (FB-1482): the thread read shows every post's chat id, a room agent's included,
    // and says so of one whose record holds none; the master settles with the id it read
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id, created_at)
      VALUES (${epodRoom}::uuid, ${epod}::uuid, ${T2}, 'reply', 'session', ${JSON.stringify({ text: 'AGENT-REPLY đang kiểm tra' })}::jsonb,
              'agentReply0000001', ${new Date(now - 40 * MIN).toISOString()}::timestamptz),
             (${epodRoom}::uuid, ${epod}::uuid, ${T2}, 'reply', 'session', ${JSON.stringify({ text: 'AGENT-NOID không có id' })}::jsonb,
              NULL, ${new Date(now - 39 * MIN).toISOString()}::timestamptz)`);
    const read = await api(
      w.owner,
      'GET',
      `/api/projects/${mail}/support/master-posts/threads/${T2}?rid=${chat.rid3}`,
    );
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const posts = read.body.posts as { by: string; text: string; message: string | null }[];
    const byText = (t: string) => posts.find((p) => p.text.includes(t));
    expect(byText('AGENT-REPLY')).toMatchObject({ by: 'agent', message: 'agentReply0000001' });
    expect(byText('AGENT-NOID')).toMatchObject({ by: 'agent', message: null });
    expect(String(read.body.noMessage)).toContain('`message: null`');
    const answer = byText('Đã lên 1.31.1')?.message;
    expect(answer).toBe(own);
    const unknown = await api(w.owner, 'POST', `/api/projects/${mail}/support/master-settles`, {
      ...{ rid: chat.rid3, thread: T2, messages: [id] },
      ...{ answer: 'NoSuchMessage0001', reason: 'an answer nobody posted' },
    });
    expect(JSON.stringify(unknown.body)).toContain(
      'the thread read lists it as `message` on every post',
    );
    const settled = await api(w.owner, 'POST', `/api/projects/${mail}/support/master-settles`, {
      rid: chat.rid3,
      thread: T2,
      messages: [id],
      answer,
      reason: 'my post of 10:20 answered it and did not name it',
    });
    expect(settled.status, JSON.stringify(settled.body)).toBe(201);
    expect((await roomMessagesOwed(mail)).map((m) => m.id)).not.toContain(id);
  });
});

describe('ISS-2288 c115 (FB-1503): a check notice the master already told is cleared through the settle door', () => {
  const CHECK = 'check:stale-issues-mail:0123456789ab';
  async function notice(): Promise<string> {
    const [row] = await rows<{ id: string }>(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, output, external_id, created_at)
      VALUES (${epodRoom}::uuid, ${epod}::uuid, ${CHECK}, 'message_in', 'core',
              ${JSON.stringify({ note: 'Owner notice for Sidcorp Mail: 3 issues stale.', check: 'stale-issues-mail' })}::jsonb,
              ${JSON.stringify({ voiced: { projects: [mail], basis: 'only' } })}::jsonb,
              ${CHECK}, ${new Date(now - 30 * MIN).toISOString()}::timestamptz)
      RETURNING id`);
    return String(row?.id);
  }

  it('settles it against the post in the project’s own thread, lists it by its thread, and refuses another project', async () => {
    const id = await notice();
    seq += 1;
    const told = `told-${seq}`;
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, external_id, created_at)
      VALUES (${epodRoom}::uuid, ${epod}::uuid, ${THREAD_MAIL}, 'routed', 'session', 'master_post',
              ${JSON.stringify({ text: '3 issue đang đứng, em xử lý trong hôm nay', by: w.ownerId, for: mail })}::jsonb, ${told},
              ${new Date(now - 20 * MIN).toISOString()}::timestamptz)`);
    const listed = await api(
      w.owner,
      'GET',
      `/api/projects/${mail}/support/master-owed?rid=${chat.rid3}&thread=${encodeURIComponent(CHECK)}`,
    );
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect((listed.body.owed as { id: string }[]).map((m) => m.id)).toEqual([id]);

    const lines = chat.lines.length;
    const body = {
      rid: chat.rid3,
      thread: CHECK,
      messages: [id],
      answer: told,
      reason: 'told in our thread at 10:10',
    };
    const other = await api(w.owner, 'POST', `/api/projects/${epod}/support/master-settles`, body);
    expect(JSON.stringify(other.body)).toContain('SUPPORT_MASTER_SETTLE_NOT_OWED');
    const settled = await api(
      w.owner,
      'POST',
      `/api/projects/${mail}/support/master-settles`,
      body,
    );
    expect(settled.status, JSON.stringify(settled.body)).toBe(201);
    expect((await roomMessagesOwed(mail)).map((m) => m.id)).not.toContain(id);
    expect(chat.lines.length, 'nothing was posted again').toBe(lines);
    const shown = await api(
      w.owner,
      'GET',
      `/api/projects/${mail}/support/master-settles?rid=${chat.rid3}&thread=${encodeURIComponent(CHECK)}`,
    );
    expect((shown.body.settles as { answer: string }[]).map((x) => x.answer)).toEqual([told]);
  });

  it('the post door refuses a check notice by naming the settle door, with a call that works', async () => {
    const out = await api(w.owner, 'POST', `/api/projects/${mail}/support/master-posts`, {
      rid: chat.rid3,
      thread: CHECK,
      text: 'đã báo',
    });
    expect(out.status).toBe(400);
    expect(JSON.stringify(out.body)).toContain('support/master-settles');
    expect(JSON.stringify(out.body)).toContain(CHECK);
  });
});

describe('ISS-2288 c138 (FB-1752): a master reads a thread past its newest 20 posts', () => {
  it('reaches back to a named message however many posts followed it, and says when older or newer posts were left out', async () => {
    const T = 'WINDOWthread00001';
    const values = Array.from({ length: 50 }, (_, i) => {
      const at = new Date(now - (60 - i) * MIN).toISOString();
      return sql`(${epodRoom}::uuid, ${epod}::uuid, ${T}, 'message_in', 'member', 'u-owner', 'owner',
        ${JSON.stringify({ text: `WINDOW-${i}` })}::jsonb, ${`windowMsg${String(i).padStart(8, '0')}`}, ${at}::timestamptz)`;
    });
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, external_id, created_at)
      VALUES ${sql.join(values, sql`, `)}`);
    const base = `/api/projects/${mail}/support/master-posts/threads/${T}?rid=${chat.rid3}`;
    const texts = (body: Record<string, unknown>) =>
      (body.posts as { text: string }[]).map((p) => p.text);

    const newest = await api(w.owner, 'GET', base);
    expect(newest.status, JSON.stringify(newest.body)).toBe(200);
    expect(texts(newest.body)).toHaveLength(20);
    expect(texts(newest.body)[0]).toBe('WINDOW-30');
    expect(String(newest.body.earlier)).toContain('older posts were left out');
    expect(newest.body.later).toBeUndefined();

    const from = await api(w.owner, 'GET', `${base}&message=windowMsg00000003&n=5`);
    expect(texts(from.body)).toEqual(['WINDOW-3', 'WINDOW-4', 'WINDOW-5', 'WINDOW-6', 'WINDOW-7']);
    expect(String(from.body.earlier)).toContain('older posts were left out');
    expect(String(from.body.later)).toContain('newer posts were left out');

    const before = String(newest.body.earlier).match(/&before=([^&\s]+)/)?.[1];
    const older = await api(w.owner, 'GET', `${base}&before=${before}&n=200`);
    expect(texts(older.body)).toHaveLength(30);
    expect(texts(older.body)[0]).toBe('WINDOW-0');
    expect(older.body.earlier).toBeUndefined();

    const bad = await api(w.owner, 'GET', `${base}&n=201`);
    expect(bad.status).toBe(400);
    const gone = await api(w.owner, 'GET', `${base}&message=NoSuchMessage0001`);
    expect(JSON.stringify(gone.body)).toContain('SUPPORT_MESSAGE_UNKNOWN');
  });
});
