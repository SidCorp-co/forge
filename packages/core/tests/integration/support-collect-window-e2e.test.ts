import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { placeEach, type ReceiverTurn, untilReceived } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/collect.ts
// @direct-test-of packages/core/src/support/collect-route.ts
// @direct-test-of packages/core/src/support/receiver-state.ts
// @direct-test-of packages/core/src/support/receiver-turn.ts

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const turns: ReceiverTurn[] = [];

const collectUrl = (q = '') => `/api/projects/${w.projectId}/support/collect${q}`;
const read = async (since: string, until: string) => {
  const out = await api(
    w.owner,
    'GET',
    collectUrl(`?since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}`),
  );
  expect(out.status, JSON.stringify(out.body)).toBe(200);
  return (out.body.collect as { rooms: { unplaced: number; threads: unknown[] }[] }).rooms;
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
});
