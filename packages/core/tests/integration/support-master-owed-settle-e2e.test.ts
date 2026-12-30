import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { casesOwedPorts } from '../../src/execution-ports-cases.js';
import { recordPromise, roomPromisesOwed } from '../../src/support/master-promise.js';
import { retractBacklogBlocks } from '../../src/support/master-voice-backlog.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { knownThread } from '../../src/support/outcome.js';
import { reactAct } from '../../src/support/react-act.js';
import { requestSlips } from '../../src/support/request-slips.js';
import { roomById } from '../../src/support/store.js';
import { api } from '../helpers/api.js';
import { createTestProject, rows } from '../helpers/factories.js';
import { placeMessage } from '../helpers/placed-message.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/master-post-answer.ts
// @direct-test-of packages/core/src/support/master-promise.ts
// @direct-test-of packages/core/src/support/placed-exchange.ts
// @direct-test-of packages/core/src/support/thread-answer.ts
// @direct-test-of packages/core/src/support/request-slips.ts
// @direct-test-of packages/core/drizzle/migrations/0803_a_retracted_backlog_message_no_master_answered_is_owed_again.sql
// ISS-2207 / FB-836: what a master post settles and shows, whose promise it is, a fact placed before the v6 teaching,
// and which rows migration 0803 restores.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let roomId = '';
let EPOD = '';
const MIN = 60_000;
const T0 = Date.now() - 60 * MIN;
const at = (min: number) => new Date(T0 + min * MIN);
const THREAD = '2LXqedA3ctDszKwHY';
let seq = 0;

/** A member message placed by the receiver on `projects` as `points`, as the receiver's `place` door leaves it. */
async function seedPlaced(o: {
  text: string;
  created: Date;
  projects: string[];
  points: string[];
  author?: string;
  voiced?: Record<string, unknown>;
  thread?: string;
}) {
  const n = ++seq;
  const [row] = await rows<{ id: string }>(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${o.thread ?? THREAD}, 'message_in', 'member', ${o.author ?? 'u-owner'}, 'someone',
                ${JSON.stringify({ text: o.text })}::jsonb,
                ${JSON.stringify({ ...(o.voiced ? { voiced: o.voiced } : { voiced: { projects: o.projects, basis: 'placed' } }), receiver: { state: 'placed', attempt: 1, at: new Date(o.created.getTime() + MIN).toISOString() } })}::jsonb,
                ${`ext-${n}`}, ${sqlTimestamp(o.created)}, ${sqlTimestamp(o.created)}) RETURNING id`,
  );
  const id = String(row?.id);
  for (const p of o.points) {
    const [kind, state] = p.split(':') as [string, string];
    await placeMessage(id, o.projects, { kind, state });
  }
  return id;
}

const masterPost = (
  when: Date,
  o: { answers?: string[]; thread?: string; promise?: { what: string } } = {},
) =>
  db.execute(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${o.thread ?? THREAD}, 'routed', 'session', 'master_post',
                ${JSON.stringify({ text: 'answered', ...(o.answers ? { answers: o.answers } : {}), ...(o.promise ? { promise: o.promise } : {}) })}::jsonb, ${sqlTimestamp(when)})`,
  );

const clear = () => db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
const owedTo = async (project: string) => (await roomMessagesOwed(project)).map((m) => m.text);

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
  const [r] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${w.projectId}::uuid`,
  );
  roomId = String(r?.id);
  EPOD = (await createTestProject(w.ownerId, { name: 'Epod Test' })).id;
}, 120_000);

afterAll(async () => {
  await clear();
  await w.stop();
});

describe('ISS-2207: migration 0803 restores only the rows 0802 retracted that no master answered', () => {
  const MIGRATION = new URL(
    '../../drizzle/migrations/0803_a_retracted_backlog_message_no_master_answered_is_owed_again.sql',
    import.meta.url,
  );
  const retractedBlock = (project: string) => ({
    projects: [project],
    basis: 'placed',
    backlog: true,
    retracted: { issue: 'ISS-2207', reason: 'carried in error' },
  });
  const isRetracted = async (id: string) => {
    const [r] = await rows<{ retracted: boolean; marker: string | null }>(
      sql`SELECT (output->'voiced' ? 'retracted') AS retracted, output->'voiced'->>'unretracted' AS marker FROM support_actions WHERE id = ${id}::uuid`,
    );
    return r;
  };

  it('un-retracts an unanswered row with its marker, keeps one a master posted after, one placed elsewhere and one 0802 never retracted', async () => {
    await clear();
    const unanswered = await seedPlaced({
      text: 'unanswered',
      created: at(10),
      projects: [w.projectId],
      points: ['wait:open'],
      voiced: retractedBlock(w.projectId),
      thread: 'M1',
    });
    const answered = await seedPlaced({
      text: 'answered',
      created: at(10),
      projects: [w.projectId],
      points: ['wait:open'],
      voiced: retractedBlock(w.projectId),
      thread: 'M2',
    });
    await masterPost(at(20), { thread: 'M2' });
    const elsewhere = await seedPlaced({
      text: 'placed elsewhere',
      created: at(11),
      projects: [EPOD],
      points: ['wait:open'],
      voiced: retractedBlock(w.projectId),
      thread: 'M3',
    });
    const other = await seedPlaced({
      text: 'retracted by someone else',
      created: at(12),
      projects: [w.projectId],
      points: ['wait:open'],
      voiced: { ...retractedBlock(w.projectId), retracted: { issue: 'ISS-1' } },
      thread: 'M4',
    });
    const sqlText = readFileSync(MIGRATION, 'utf8').split('--> statement-breakpoint')[1] as string;
    await db.execute(sql.raw(sqlText));
    expect(await isRetracted(unanswered)).toEqual({ retracted: false, marker: 'ISS-2207' });
    expect((await isRetracted(answered))?.retracted).toBe(true);
    expect((await isRetracted(elsewhere))?.retracted).toBe(true);
    expect((await isRetracted(other))?.retracted).toBe(true);
    // `answered` carries 0802's mark and a post that names nothing follows it, which settles nothing (judge 14): owed again.
    expect((await owedTo(w.projectId)).sort()).toEqual(['answered', 'unanswered']);
  });
});

describe('FB-836: the master-posts answer itself shows the owed item gone, and says what it settled', () => {
  it('a post with no `answers` settles none (judge 14); one naming another message leaves this one standing', async () => {
    await clear();
    const thread = await chat.say(chat.bob, 'Em kiểm tra giúp anh mục này nhé.');
    const a = await seedPlaced({
      text: 'A',
      created: at(10),
      projects: [w.projectId],
      points: ['wait:open'],
      thread,
    });
    const b = await seedPlaced({
      text: 'B',
      created: at(11),
      projects: [w.projectId],
      points: ['wait:open'],
      thread,
    });
    const post = (body: Record<string, unknown>) =>
      api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, {
        thread,
        rid: chat.rid,
        ...body,
      });
    const named = await post({ text: 'Đã xử lý mục A.', answers: [a] });
    expect(named.status, JSON.stringify(named.body)).toBe(201);
    const afterNamed = named.body as { owed: { id: string }[]; note?: string };
    expect(afterNamed.owed.map((o) => o.id)).toEqual([b]);
    expect(afterNamed.note).toContain(`settled ${a}`);
    expect(await owedTo(w.projectId)).toEqual(['B']);
    const plain = await post({ text: 'Mục B cũng xong rồi.' });
    expect(plain.status, JSON.stringify(plain.body)).toBe(201);
    expect((plain.body as { owed: { id: string }[] }).owed.map((o) => o.id)).toEqual([b]);
    expect((plain.body as { note?: string }).note).toContain('settled none');
    expect(await owedTo(w.projectId)).toEqual(['B']);
    const named2 = await post({ text: 'Mục B xong.', answers: [b] });
    expect(named2.status, JSON.stringify(named2.body)).toBe(201);
    expect(await owedTo(w.projectId)).toEqual([]);
  });
});

describe('ISS-2288 c11: a request stays owed until its outcome is posted', () => {
  it('a reaction and a status post making a promise leave it owed; the outcome naming it settles it', async () => {
    await clear();
    const thread = await chat.say(chat.bob, 'Em xuất giúp anh báo cáo tháng này nhé.');
    const asked = await seedPlaced({
      text: 'the request',
      created: at(10),
      projects: [w.projectId],
      points: ['wait:open'],
      thread,
    });
    await db.execute(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, external_id, output, created_at)
          VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'operation', 'session', 'react', 'ext-react',
                  ${JSON.stringify({ emoji: 'eyes' })}::jsonb, ${sqlTimestamp(at(11))})`,
    );
    expect(await owedTo(w.projectId), 'a reaction settled the request').toEqual(['the request']);
    const post = (body: Record<string, unknown>) =>
      api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, {
        thread,
        rid: chat.rid,
        ...body,
      });
    const status = await post({
      text: 'Em đang xuất báo cáo, xong em gửi anh.',
      answers: [asked],
      promise: { what: 'send the monthly report' },
    });
    expect(status.status, JSON.stringify(status.body)).toBe(201);
    expect(await owedTo(w.projectId), 'a status post settled the request').toEqual(['the request']);
    expect((status.body as { note?: string }).note).toContain('stay owed');
    const promise = (status.body as { promise?: string }).promise;
    const outcome = await post({ text: 'Báo cáo tháng đây ạ.', answers: [asked], closes: promise });
    expect(outcome.status, JSON.stringify(outcome.body)).toBe(201);
    expect(await owedTo(w.projectId)).toEqual([]);
  });
});

describe('ISS-2288 c9: a request gets a reaction within 10 minutes, then exactly one result in its thread', () => {
  it('goes red on a late or missing reaction, on no result past a status line, and on two results', async () => {
    await clear();
    const room = (await roomById(roomId)) as NonNullable<Awaited<ReturnType<typeof roomById>>>;
    const thread = await chat.say(chat.bob, 'Anh cần đổi ca tuần sau.');
    await expect.poll(() => knownThread(room, thread), { timeout: 20_000 }).toBeTruthy();
    const request = (min: number, text: string) =>
      seedPlaced({
        text,
        created: new Date(Date.now() - min * MIN),
        projects: [w.projectId],
        points: ['wait:open'],
        thread,
      });
    const externalOf = async (id: string) =>
      String(
        (
          await rows<{ e: string }>(
            sql`SELECT external_id AS e FROM support_actions WHERE id = ${id}::uuid`,
          )
        )[0]?.e,
      );
    const react = async (id: string, afterMin: number) => {
      const message = await externalOf(id);
      const out = await reactAct(room, { action: 'react', thread, message, emoji: 'eyes' });
      expect(out.ok, JSON.stringify(out)).toBe(true);
      await rows(
        sql`UPDATE support_actions SET created_at = (SELECT created_at FROM support_actions WHERE id = ${id}::uuid) + make_interval(mins => ${afterMin})
            WHERE tool = 'react' AND external_id = ${message}`,
      );
    };
    const post = (body: Record<string, unknown>) =>
      api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, {
        thread,
        rid: chat.rid,
        ...body,
      });
    const slipsOf = async () =>
      Object.fromEntries((await requestSlips([roomId])).map((r) => [r.id, r.slips]));

    const unacknowledged = await request(30, 'no reaction');
    const statusOnly = await request(29, 'status only');
    await react(statusOnly, 2);
    await post({
      text: 'Em đang đổi ca, xong em báo.',
      answers: [statusOnly],
      promise: { what: 'change the shift' },
    });
    const twice = await request(28, 'two results');
    await react(twice, 2);
    await post({ text: 'Đã đổi ca.', answers: [twice] });
    await post({ text: 'Ca mới là ca chiều.', answers: [twice] });
    const kept = await request(27, 'kept');
    await react(kept, 2);
    await post({ text: 'Đã đổi sang ca sáng.', answers: [kept] });
    const late = await request(26, 'late reaction');
    await react(late, 15);
    await post({ text: 'Đã đổi ca cho anh.', answers: [late] });

    expect(await slipsOf()).toEqual({
      [unacknowledged]: ['no-reaction-in-10-min', 'no-result-yet'],
      [statusOnly]: ['no-result-yet'],
      [twice]: ['more-than-one-result'],
      [late]: ['no-reaction-in-10-min'],
    });
    const owed = async (projectId: string) =>
      Object.fromEntries(
        ((await casesOwedPorts.requestSlipsOwed?.(projectId)) ?? []).map((r) => [r.id, r.slips]),
      );
    // ISS-2288 c177 (FB-1828): a breach whose message the owed list no longer holds is no work for the pass
    expect(await owed(w.projectId), "the master's pass reads no slip").toEqual({
      [unacknowledged]: ['no-reaction-in-10-min'],
    });
    expect(await owed(EPOD)).toEqual({});
  });
});

describe('ISS-2283 c100 (FB-1736): a master acknowledges a request by a post naming it within 10 minutes', () => {
  it('counts a delivered promise naming the message at 2 minutes as the reaction, never as its result; at 12 minutes it is late', async () => {
    await clear();
    const thread = 'kQ8vYc2mHn4RtWb7x';
    const asked = (min: number, text: string) =>
      seedPlaced({
        text,
        created: new Date(Date.now() - min * MIN),
        projects: [w.projectId],
        points: ['wait:open'],
        thread,
      });
    const quick = await asked(30, 'acknowledged by a promise at 2 minutes');
    const slow = await asked(29, 'acknowledged by a promise at 12 minutes');
    const undelivered = await asked(28, 'a promise that never reached the room');
    const promise = { what: 'look into it' };
    await masterPost(new Date(Date.now() - 28 * MIN), { answers: [quick], thread, promise });
    await masterPost(new Date(Date.now() - 17 * MIN), { answers: [slow], thread, promise });
    await masterPost(new Date(Date.now() - 26 * MIN), { answers: [undelivered], thread, promise });
    await db.execute(
      sql`UPDATE support_actions SET external_id = 'sent-' || id::text WHERE room_id = ${roomId}::uuid AND tool = 'master_post'
            AND NOT (input->'answers' ? ${undelivered})`,
    );
    expect(Object.fromEntries((await requestSlips([roomId])).map((r) => [r.id, r.slips]))).toEqual({
      [quick]: ['no-result-yet'],
      [slow]: ['no-reaction-in-10-min', 'no-result-yet'],
      [undelivered]: ['no-reaction-in-10-min', 'no-result-yet'],
    });
  });
});

describe('ISS-2288 c9: a slip names only what is or was owed to this master', () => {
  it('still names two results and a late reaction after the boot sweep took the answered request’s wait mark (ISS-1963)', async () => {
    await clear();
    const thread = 'dMRrXhkebxBc3DpQK';
    const asked = await seedPlaced({
      text: 'Nhờ xem giúp đơn hôm nay',
      created: new Date(Date.now() - 30 * MIN),
      projects: [w.projectId],
      points: ['wait:open'],
      thread,
    });
    await masterPost(new Date(Date.now() - 13 * MIN), { answers: [asked], thread });
    await masterPost(new Date(Date.now() - 2 * MIN), { answers: [asked], thread });
    await db.execute(
      sql`UPDATE support_actions SET external_id = 'sent-' || id::text WHERE room_id = ${roomId}::uuid AND tool = 'master_post'`,
    );
    const both = { [asked]: ['no-reaction-in-10-min', 'more-than-one-result'] };
    const read = async () =>
      Object.fromEntries((await requestSlips([roomId])).map((r) => [r.id, r.slips]));
    const pass = async () => (await casesOwedPorts.requestSlipsOwed?.(w.projectId)) ?? [];
    expect(await read()).toEqual(both);
    expect(await retractBacklogBlocks()).toBeGreaterThan(0);
    expect(await read()).toEqual(both);
    // ISS-2288 c177 (FB-1828): answered, its breaches are said in the room's record, never handed to the pass again
    expect(await pass()).toEqual([]);
  });

  it("leaves out a core notice, a retracted placement, a bot's reply, talk between others, a quick answer and a settle", async () => {
    await clear();
    const thread = 'XQHEiGjSv8HTytmpY';
    const ago = (min: number) => new Date(Date.now() - min * MIN);
    const asked = (min: number, text: string, o: Partial<Parameters<typeof seedPlaced>[0]> = {}) =>
      seedPlaced({
        text,
        created: ago(min),
        projects: [w.projectId],
        points: ['wait:open'],
        thread,
        ...o,
      });
    const routed = (min: number, tool: string, input: Record<string, unknown>) =>
      db.execute(
        sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
            VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'routed', 'session', ${tool}, ${JSON.stringify(input)}::jsonb, ${sqlTimestamp(ago(min))})`,
      );
    await db.execute(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, output, created_at)
          VALUES (${roomId}::uuid, ${w.projectId}::uuid, 'check:owner-evening-forge', 'message_in', 'core',
                  ${JSON.stringify({ note: 'Owner notice for forge.', check: 'owner-evening-forge' })}::jsonb,
                  ${JSON.stringify({ voiced: { projects: [w.projectId], basis: 'named' } })}::jsonb, ${sqlTimestamp(ago(50))}) `,
    );
    await db.execute(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, created_at)
          VALUES (${roomId}::uuid, ${w.projectId}::uuid, 'check:owner-evening-forge', 'check_result', 'session', '{}'::jsonb, ${sqlTimestamp(ago(45))})`,
    );
    await asked(48, 'Ủa gom được nữa không?', {
      voiced: {
        projects: [w.projectId],
        basis: 'placed',
        retracted: {
          at: ago(20).toISOString(),
          issue: 'ISS-2207',
          reason: 'not a person’s open question',
        },
      },
    });
    await db.execute(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, input, created_at)
          VALUES (${roomId}::uuid, ${w.projectId}::uuid, 'BczvXgWfKFx8abiPZ', 'message_in', 'member', 'u-roto',
                  ${JSON.stringify({ text: 'Lịch đề xuất tuần sau', bot: true })}::jsonb, ${sqlTimestamp(ago(55))})`,
    );
    await asked(47, 'Dạ roto đây. Máy khởi động lại lúc 02:00.', {
      author: 'u-roto',
    });
    await asked(46, 'Alo @roto', { points: ['fact:open'] });
    const quick = await asked(44, 'Sao rồi, checkin đi');
    await masterPost(ago(38), { answers: [quick], thread });
    const settled = await asked(42, 'Tình hình issue trên forge dev');
    await db.execute(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, external_id, created_at)
          VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'operation', 'session', 'react',
                  (SELECT external_id FROM support_actions WHERE id = ${settled}::uuid), ${sqlTimestamp(ago(40))})`,
    );
    await routed(20, 'master_settle', { answers: [settled], for: w.projectId });
    const real = await asked(40, 'Gom đi cà cho làm luôn đi chứ nhỉ');

    expect(Object.fromEntries((await requestSlips([roomId])).map((r) => [r.id, r.slips]))).toEqual({
      [real]: ['no-reaction-in-10-min', 'no-result-yet'],
    });
    const owed = (await casesOwedPorts.requestSlipsOwed?.(w.projectId)) ?? [];
    expect(Object.fromEntries(owed.map((r) => [r.id, r.slips]))).toEqual({
      [real]: ['no-reaction-in-10-min'],
    });
    expect((await roomMessagesOwed(w.projectId)).map((m) => m.id)).toEqual([real]);
  });
});

describe('ISS-2207 c5: a promise is charged to the project of the master that made it, not to the record it went through', () => {
  it('is owed by the making project’s master and by no other', async () => {
    await clear();
    const room = (await roomById(roomId)) as NonNullable<Awaited<ReturnType<typeof roomById>>>;
    const id = await recordPromise(
      room,
      THREAD,
      'u-1',
      { what: 'ask 3 things', dueInHours: 1 },
      new Date(T0 - 4 * 3_600_000),
      EPOD,
    );
    expect((await roomPromisesOwed(EPOD)).map((p) => p.id)).toEqual([id]);
    expect(await roomPromisesOwed(w.projectId)).toEqual([]);
  });
});

describe('ISS-2207: a placement made before the v6 teaching says nothing about a fact point', () => {
  it('reads a pre-v6 message on a fact as owed, and the same placement after it as an exchange', async () => {
    await clear();
    const old = await seedPlaced({
      text: 'direction on a fact',
      created: at(10),
      projects: [w.projectId],
      points: ['fact:open'],
    });
    await seedPlaced({
      text: 'v6 chatter',
      created: at(11),
      projects: [w.projectId],
      points: ['fact:open'],
      author: 'u-roto',
    });
    await db.execute(
      sql`UPDATE conversation_placements SET created_at = '2026-12-23T22:20:00Z' WHERE message_id IN (SELECT cm.id FROM conversation_messages cm WHERE cm.content = 'direction on a fact')`,
    );
    expect(old).toBeTruthy();
    expect(await owedTo(w.projectId)).toEqual(['direction on a fact']);
  });
});
