import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { warmColdRooms } from '../../src/support/index.js';
import { backfillBoundRooms, resetBackfillForTest } from '../../src/support/backfill.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/backfill.ts
// @direct-test-of packages/core/src/support/warm.ts
//
// ISS-2231: a message a person wrote in a bound room while core was down never arrived on the stream and
// nothing read it later. On boot the receiver reads each bound room's history since the last message it saw
// and takes what is missing through the live inbound path, once per external message id.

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
    resetBackfillForTest();
    await warmColdRooms(); // the boot sweep runs it
    // after: present, once
    expect(await copies(asked)).toBe(1);
    expect((await operations()).at(-1)?.input.missed).toBe(1);
    // a second boot reads the same history and takes nothing twice, and records that it found nothing
    resetBackfillForTest();
    await backfillBoundRooms();
    expect(await copies(asked)).toBe(1);
    expect((await operations()).at(-1)?.input.missed).toBe(0);
  });
});
