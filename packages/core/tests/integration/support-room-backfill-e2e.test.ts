import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { readMasterWork } from '../../src/masters/owed-compose.js';
import { resetBackfillForTest } from '../../src/support/backfill.js';
import { warmColdRooms } from '../../src/support/index.js';
import { hearBoundRooms, resetHearingForTest } from '../../src/support/room-hearing.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/backfill.ts
// @direct-test-of packages/core/src/support/warm.ts
// @direct-test-of packages/core/src/support/room-hearing.ts

/** A restart of core: nothing is held of what was read. */
function restarted(): void {
  resetBackfillForTest();
  resetHearingForTest();
}

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
const SUPPORT = { product: 'Catalog, the shop back office', readers: 'users' };
const OWNER = { userId: 'u-owner', username: 'owner' };

const copies = (id: string) =>
  rows<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
     WHERE r.rid = ${chat.rid} AND a.kind = 'message_in' AND a.actor_kind = 'member' AND a.external_id = ${id}`).then(
    (r) => r[0]?.n ?? 0,
  );
const operations = () =>
  rows<{ input: { missed?: number; read?: number } }>(sql`
    SELECT a.input FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
     WHERE r.rid = ${chat.rid} AND a.kind = 'operation' AND a.tool = 'room_backfill' ORDER BY a.created_at`);

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Support bot',
    config: { serverUrl: chat.serverUrl },
    secrets: { authToken: chat.bot.authToken, userId: chat.bot.userId },
    bindings: [
      {
        projectId: w.projectId,
        role: 'service',
        target: { provider: 'rocketchat', rids: [chat.rid], support: SUPPORT },
      },
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  await settleOutbox();
  await w.settleWarm();
}, 120_000);

afterAll(() => w.stop());

describe('a bound room is read for what its group said while core was down (ISS-2231)', () => {
  it('takes a message written while down once, and says so when a read finds nothing new', async () => {
    const asked = chat.wroteWhileAway(
      chat.rid,
      OWNER,
      'Sửa giúp tôi phần token hôm qua',
      new Date(Date.now() - 10 * 60_000),
    );
    // before: the stream never carried it and nothing read the history, so the record holds none
    expect(await copies(asked)).toBe(0);
    restarted();
    await warmColdRooms();
    expect(await copies(asked)).toBe(1);
    expect((await operations()).at(-1)?.input.missed).toBe(1);
    restarted();
    await hearBoundRooms();
    expect(await copies(asked)).toBe(1);
    expect((await operations()).at(-1)?.input.missed).toBe(0);
  });
  it('finds a lost message that older than the newest one already held (vwyQ2EJAauyYNiAW7, ISS-2231 c3)', async () => {
    const newer = chat.wroteWhileAway(
      chat.rid,
      OWNER,
      'Tin nhắn mới hơn đã có',
      new Date(Date.now() - 20 * 60_000),
    );
    restarted();
    await hearBoundRooms();
    expect(await copies(newer)).toBe(1);
    const lost = chat.wroteWhileAway(
      chat.rid,
      OWNER,
      'Tin nhắn bị mất lúc core tắt',
      new Date(Date.now() - 30 * 60_000),
    );
    expect(await copies(lost)).toBe(0);
    restarted();
    await hearBoundRooms();
    expect(await copies(lost)).toBe(1);
    expect(await copies(newer)).toBe(1);
    await w.settleMoving();
  });
  it('keeps a message the bot posted after in its thread, as answered, never leaving it out (ISS-2231 c1 planted)', async () => {
    const asked = chat.wroteWhileAway(
      chat.rid,
      OWNER,
      'Cho tôi xem báo cáo tuần này',
      new Date(Date.now() - 40 * 60_000),
    );
    chat.wroteWhileAway(
      chat.rid,
      { userId: chat.bot.userId, username: 'support-bot' },
      'Release check: all green',
      new Date(Date.now() - 35 * 60_000),
      { tmid: asked },
    );
    restarted();
    await hearBoundRooms();
    expect(await copies(asked)).toBe(1);
    const [kept] = await rows<{ context: boolean; settled: number }>(sql`
      SELECT (a.input->>'context')::boolean AS context,
             (SELECT count(*)::int FROM support_actions s WHERE s.room_id = a.room_id AND s.thread = a.thread
                AND s.kind = 'routed' AND s.tool = 'answered_elsewhere' AND s.created_at > a.created_at) AS settled
        FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
       WHERE r.rid = ${chat.rid} AND a.kind = 'message_in' AND a.external_id = ${asked}`);
    expect(kept).toEqual({ context: true, settled: 1 });
    expect((await operations()).at(-1)?.input).toMatchObject({ missed: 1, answered: 1 });
    restarted();
    await hearBoundRooms();
    expect(await copies(asked)).toBe(1);
  });

  it('briefs a history read the chat server refused as a check that could not run, and drops it once a read succeeds (ISS-2283 c97)', async () => {
    await w.settleMoving();
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid}`,
    );
    const [runner] = await rows<{ device_id: string }>(
      sql`SELECT device_id FROM runners WHERE project_id = ${w.projectId}::uuid LIMIT 1`,
    );
    const brief = async () =>
      (await readMasterWork(String(runner?.device_id), w.projectId)).work.owedLine;

    chat.historyRefusedWith = 401;
    restarted();
    await hearBoundRooms();
    const refused = await brief();
    expect(refused).toContain('could not run');
    expect(refused).toContain(`room ${room?.id}`);
    expect(refused).not.toContain(chat.rid);
    expect(refused).toContain('HTTP 401');
    expect(refused).toContain('bot account');
    expect(refused).toContain('tries the read again by itself');
    expect(refused).not.toContain('nothing answered them');
    expect(refused).not.toContain('could not take member messages');

    chat.historyRefusedWith = null;
    await hearBoundRooms();
    expect((await operations()).at(-1)?.input.missed).toBe(0);
    const after = await brief();
    expect(after).not.toContain(`room ${room?.id}`);
    expect(after).not.toContain('could not run');
  });
});
