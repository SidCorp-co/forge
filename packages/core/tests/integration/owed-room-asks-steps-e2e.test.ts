// @direct-test-of packages/core/src/execution-ports-cases.ts
// @direct-test-of packages/core/src/execution-ports-heard.ts
// @direct-test-of packages/core/src/support/master-voice-asked-open.ts
// @direct-test-of packages/core/src/support/master-voice-asked.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/own-threads.ts
// @direct-test-of packages/core/src/support/owed-reach.ts
// ISS-2304 r11: on forge-dev each statement of the owed read waits ~100 ms for a connection, so a part
// sending its reads one after another ends last; the room asks' steps must not grow with the asks open.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { ASKED_TOOL } from '../../src/support/master-voice-asked.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import { statementDepths } from '../helpers/statement-depth.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });

const ASKS = 8;
const ROOM_ASKS_STEPS = 8;

const w = new SupportWorld();
let roomId = '';

beforeAll(async () => {
  await w.start();
  const chat = w.chat as StandInRocketChat;
  const [home] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({
    rids: [chat.rid],
    support: { readers: 'users' },
    masterVoice: { projects: [String(home?.slug)] },
  });
  const [room] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${w.projectId}::uuid`,
  );
  roomId = String(room?.id);
}, 240_000);

afterAll(() => w.stop());

async function roomAsksSteps(): Promise<{ steps: number; asks: number }> {
  let asks = 0;
  const d = await statementDepths(async () => {
    const res = await api(w.owner, 'GET', `/api/projects/${w.projectId}/masters/owed`);
    expect(res.status, JSON.stringify(res.body).slice(0, 400)).toBe(200);
    asks = JSON.stringify(res.body).split('an ask of the desk').length - 1;
  }, 50);
  return { steps: d.parts.get('owed-room-asks') ?? 0, asks };
}

describe("the room asks of a master's owed read", () => {
  it('reads every open ask side by side, its steps the same for one ask as for many', async () => {
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
      SELECT ${roomId}::uuid, ${w.projectId}::uuid, 'th-' || g, 'reply', 'session', ${ASKED_TOOL},
             jsonb_build_object('of', gen_random_uuid()::text, 'text', 'an ask of the desk ' || g, 'to', 'Lan'),
             now() - g * interval '1 hour'
        FROM generate_series(1, ${ASKS}) g`);
    const many = await roomAsksSteps();
    expect(many.asks, 'every open ask is listed').toBe(ASKS);
    expect(
      many.steps,
      `the room asks took ${many.steps} steps for ${ASKS} open asks`,
    ).toBeLessThanOrEqual(ROOM_ASKS_STEPS);
  });
});
