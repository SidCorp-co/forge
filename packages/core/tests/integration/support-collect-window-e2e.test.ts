import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { resumeCollected } from '../../src/support/collect.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { placeEach, type ReceiverTurn, untilReceived } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/collect.ts
// @direct-test-of packages/core/src/support/collect-route.ts
// @direct-test-of packages/core/src/support/receiver-state.ts
// @direct-test-of packages/core/src/support/receiver-turn.ts
// @direct-test-of packages/core/src/support/index.ts

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const turns: ReceiverTurn[] = [];

type CollectRoom = {
  placed: number;
  placedByCollect: number;
  unplaced: number;
  queued: number;
  inReceiver: number;
  threads: unknown[];
};
const total = (rooms: CollectRoom[], k: keyof Omit<CollectRoom, 'threads'>) =>
  rooms.reduce((n, r) => n + r[k], 0);

const wakesOf = async (of: { id: string }[]) =>
  (
    await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM pipeline_outbox
       WHERE type = 'roomAsk.asked' AND payload->>'askId' IN (${sql.join(
         of.map((r) => sql`${r.id}`),
         sql`, `,
       )})`)
  )[0]?.n;

const placedOf = async (text: string) =>
  (
    await rows<{ n: number }>(sql`SELECT count(DISTINCT p.message_id)::int AS n
      FROM conversation_placements p JOIN conversation_messages cm ON cm.id = p.message_id
     WHERE cm.content LIKE ${`%${text}%`}`)
  )[0]?.n ?? 0;

const collectUrl = (q = '') => `/api/projects/${w.projectId}/support/collect${q}`;
const read = async (since: string, until: string) => {
  const out = await api(
    w.owner,
    'GET',
    collectUrl(`?since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}`),
  );
  expect(out.status, JSON.stringify(out.body)).toBe(200);
  return (out.body.collect as { rooms: CollectRoom[] }).rooms;
};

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
  w.box.receiverModel = placeEach;
}, 120_000);

afterAll(() => w.stop());

describe('a door collects a window of a room through the receiver (D1)', () => {
  it('goes red on an unplaced message of the window, then places it chunk by chunk, green once collected', async () => {
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const first = await chat.say(chat.bob, 'collect probe 0');
    for (let i = 1; i < 13; i++) await chat.say(chat.bob, `collect probe ${i}`, first);
    const other = await chat.say(chat.bob, 'collect other thread');
    await expect
      .poll(
        async () =>
          (
            await rows<{ n: number }>(
              sql`SELECT count(DISTINCT message_id)::int AS n FROM conversation_placements`,
            )
          )[0]?.n,
        { timeout: 40_000 },
      )
      .toBe(14);
    await untilReceived();
    const until = new Date(Date.now() + 60_000).toISOString();
    await rows(sql`DELETE FROM conversation_placements`);
    const red = await read(since, until);
    expect(red.reduce((n, r) => n + r.unplaced, 0)).toBe(14);
    expect(red.flatMap((r) => r.threads).length).toBe(2);
    expect(other).toBeTruthy();

    w.box.receiverModel = async (turn, tree) => {
      turns.push(turn);
      await placeEach(turn, tree);
    };
    const run = await api(w.owner, 'POST', collectUrl(), { since, until });
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    await expect
      .poll(async () => (await read(since, until)).reduce((n, r) => n + r.unplaced, 0), {
        timeout: 60_000,
      })
      .toBe(0);
    expect(turns.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...turns.map((t) => t.place.length))).toBeLessThanOrEqual(10);
    expect(turns.flatMap((t) => t.place).length).toBe(14);
    const woken = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_actions WHERE kind = 'reply'`,
    );
    expect(woken[0]?.n).toBe(0);
  });

  it('refuses a window by name, and a window outside the history collects nothing', async () => {
    const bad = await api(w.owner, 'POST', collectUrl(), {
      since: '2026-01-01T00:00:00.000Z',
      until: '2026-12-01T00:00:00.000Z',
    });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(bad.body)).toContain('longer than 31 days');
    const none = await read('2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z');
    expect(none.reduce((n, r) => n + r.unplaced, 0)).toBe(0);
  });

  it('places a planted window of week-old history chunk by chunk, a live message arriving meanwhile first, waking no master', async () => {
    const first = await chat.say(chat.bob, 'window probe a0');
    for (let i = 1; i < 12; i++) await chat.say(chat.bob, `window probe a${i}`, first);
    const second = await chat.say(chat.bob, 'window probe b0');
    for (let i = 1; i < 8; i++) await chat.say(chat.bob, `window probe b${i}`, second);
    await expect
      .poll(
        async () =>
          (
            await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM support_actions
               WHERE kind = 'message_in' AND input->>'text' LIKE 'window probe %' AND delivered_at IS NOT NULL`)
          )[0]?.n,
        { timeout: 40_000 },
      )
      .toBe(20);
    await untilReceived();
    const old = await rows<{ id: string }>(sql`
      UPDATE support_actions SET created_at = created_at - interval '3 days',
             input = jsonb_set(input, '{ts}', to_jsonb((COALESCE((input->>'ts')::timestamptz, created_at) - interval '3 days')::text))
       WHERE kind = 'message_in' AND input->>'text' LIKE 'window probe %'
      RETURNING id`);
    expect(old.length).toBe(20);
    await rows(sql`DELETE FROM conversation_placements p USING conversation_messages cm, support_actions m
                    WHERE p.message_id = cm.id AND cm.conversation_id = m.conversation_id
                      AND cm.external_id = m.external_id AND m.input->>'text' LIKE 'window probe %'`);
    const since = new Date(Date.now() - 4 * 86_400_000).toISOString();
    const until = new Date(Date.now() - 86_400_000).toISOString();
    const red = await read(since, until);
    expect([total(red, 'unplaced'), total(red, 'placed')]).toEqual([20, 0]);

    const order: string[][] = [];
    let release: () => void = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    w.box.receiverModel = async (turn, tree) => {
      order.push(turn.place.map((m) => m.text));
      if (order.length === 1) await held;
      await placeEach(turn, tree);
    };
    const wokenBefore = await wakesOf(old);
    const run = await api(w.owner, 'POST', collectUrl(), { since, until });
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    const queued = (run.body.collect as { rooms: (CollectRoom & { offered: number })[] }).rooms;
    expect(queued.reduce((n, r) => n + r.offered, 0)).toBe(20);
    await expect.poll(() => order.length, { timeout: 20_000 }).toBe(1);
    const mid = await read(since, until);
    expect(total(mid, 'queued') + total(mid, 'inReceiver')).toBe(20);
    const again = await api(w.owner, 'POST', collectUrl(), { since, until });
    expect(
      (again.body.collect as { rooms: { offered: number }[] }).rooms.reduce(
        (n, r) => n + r.offered,
        0,
      ),
    ).toBe(0);

    const live = await chat.say(chat.bob, 'live while collecting');
    await expect
      .poll(
        async () =>
          (
            await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM support_actions
               WHERE external_id = ${live} AND kind = 'message_in' AND output->'receiver'->>'state' = 'pending'`)
          )[0]?.n,
        { timeout: 20_000 },
      )
      .toBe(1);
    release();
    await expect
      .poll(async () => total(await read(since, until), 'unplaced'), { timeout: 60_000 })
      .toBe(0);
    const liveTurn = order.findIndex((t) => t.some((x) => x.includes('live while collecting')));
    expect(liveTurn).toBe(1);
    expect(order[1]?.some((x) => x.includes('window probe'))).toBe(false);
    expect(order.slice(2).some((t) => t.some((x) => x.includes('window probe')))).toBe(true);
    expect(Math.max(...order.map((t) => t.length))).toBeLessThanOrEqual(10);
    expect(await wakesOf(old)).toBe(wokenBefore);
    const done = await read(since, until);
    expect([total(done, 'placed'), total(done, 'placedByCollect'), total(done, 'queued')]).toEqual([
      20, 20, 0,
    ]);
  });

  it('queues again a collected message whose turn never started, and leaves one the receiver judged', async () => {
    const [notStarted, judged] = await rows<{ id: string }>(sql`
      SELECT id FROM support_actions WHERE kind = 'message_in' AND input->>'text' LIKE 'window probe a%'
       ORDER BY created_at LIMIT 2`);
    await rows(sql`DELETE FROM conversation_placements p USING conversation_messages cm, support_actions m
                    WHERE p.message_id = cm.id AND cm.conversation_id = m.conversation_id
                      AND cm.external_id = m.external_id AND m.id IN (${notStarted?.id}::uuid, ${judged?.id}::uuid)`);
    const failed = (cause: string, collected: number) =>
      sql`jsonb_set(output, '{receiver}', (output->'receiver') || jsonb_build_object('state', 'failed', 'cause', ${cause}::text, 'collected', ${collected}::int, 'at', (now() - interval '5 minutes')::text))`;
    await rows(
      sql`UPDATE support_actions SET output = ${failed('no-device: no box of the project can run a turn', 1)} WHERE id = ${notStarted?.id}::uuid`,
    );
    await rows(
      sql`UPDATE support_actions SET output = ${failed('the receiver ended its turn with the message unplaced', 1)} WHERE id = ${judged?.id}::uuid`,
    );
    expect(await resumeCollected()).toEqual([notStarted?.id]);
    await rows(
      sql`UPDATE support_actions SET output = ${failed('in-flight: a receiver turn runs', 5)} WHERE id = ${notStarted?.id}::uuid`,
    );
    expect(await resumeCollected()).toEqual([]);
  });
});

describe('a collected chunk spread over a long thread (D1)', () => {
  it('places a chunk whose unplaced messages sit more turns apart than one read shows', async () => {
    const first = await chat.say(chat.bob, 'span probe early');
    await expect.poll(() => placedOf('span probe early'), { timeout: 40_000 }).toBe(1);
    await untilReceived();
    await rows(sql`
      INSERT INTO conversation_messages (conversation_id, seq, role, author_label, content, external_id)
      SELECT m.conversation_id, m.seq + n, 'user', 'filler', 'filler turn ' || n, 'span-filler-' || n
        FROM conversation_messages m, generate_series(1, 100) AS n
       WHERE m.external_id = ${first}`);
    await chat.say(chat.bob, 'span probe late', first);
    await expect.poll(() => placedOf('span probe late'), { timeout: 40_000 }).toBe(1);
    await untilReceived();
    await rows(sql`DELETE FROM conversation_placements p USING conversation_messages cm
                    WHERE p.message_id = cm.id AND cm.content LIKE '%span probe %'`);
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const until = new Date(Date.now() + 60_000).toISOString();
    const placing: string[] = [];
    w.box.receiverModel = async (turn, tree) => {
      placing.push(...turn.place.map((m) => m.text));
      await placeEach(turn, tree);
    };
    const run = await api(w.owner, 'POST', collectUrl(), { since, until });
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    expect(
      await rows(sql`SELECT output->'receiver'->>'cause' AS cause FROM support_actions
        WHERE output->'receiver'->>'state' = 'failed' AND input->>'text' LIKE 'span probe %'`),
    ).toEqual([]);
    await expect
      .poll(
        async () => (await placedOf('span probe early')) + (await placedOf('span probe late')),
        {
          timeout: 30_000,
        },
      )
      .toBe(2);
    expect(placing.filter((t) => t.includes('span probe'))).toHaveLength(2);
  });
});
