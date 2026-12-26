import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { dropWaitingBefore } from '../../src/support/delivery.js';
import { deliverWaiting } from '../../src/support/dispatch.js';
import { carryDroppedNotesToMasters } from '../../src/support/master-voice-notes.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { recordStatusDue } from '../../src/support/master-voice-status.js';
import { roomById } from '../../src/support/store.js';
import { warmRoomsOfDevice } from '../../src/support/warm.js';
import { roomAuth } from '../../src/support/thread.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-notes.ts
// @direct-test-of packages/core/src/support/master-voice-status.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/master-voice-person.ts
// @direct-test-of packages/core/src/support/dispatch.ts
// @direct-test-of packages/core/src/support/master-voice-rewake.ts
// @direct-test-of packages/core/src/support/warm.ts
//
// ISS-1885 (REQ-128 BC-6, BC-11), sidpeak 18/12: a member's @babo request got no status for 20 hours
// because her seat on the project read as the team reporting and so owed the master nothing; four facts
// core recorded for the thread were dropped after 2 hours because a converted room has no session to take
// them. Both are kernel input: held until a master turn answers, never dropped.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let roomId = '';
const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

async function seedMember(o: {
  thread: string;
  text: string;
  key: string;
  at: Date;
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
}): Promise<string> {
  const [r] = await rows<{ id: string }>(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${o.thread}, 'message_in', 'member', ${o.key}, ${o.key.replace(/^u-/, '')},
                ${JSON.stringify({ text: o.text, ...o.input })}::jsonb, ${o.output ? JSON.stringify(o.output) : null}::jsonb,
                ${`ext-${o.text}`}, ${sqlTimestamp(o.at)}, ${sqlTimestamp(o.at)})
        RETURNING id`,
  );
  return String(r?.id);
}

/** A fact core recorded for a thread, waiting for a turn that a converted room never starts (`promise-watch.ts:answer`). */
async function seedNote(thread: string, note: string, at: Date): Promise<string> {
  const [r] = await rows<{ id: string }>(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, 'message_in', 'core',
                ${JSON.stringify({ note })}::jsonb, ${`promise:${note}`}, ${sqlTimestamp(at)})
        RETURNING id`,
  );
  return String(r?.id);
}

const row = async (id: string) =>
  (
    await rows<{ delivered_at: Date | null; output: Record<string, unknown> | null }>(
      sql`SELECT delivered_at, output FROM support_actions WHERE id = ${id}::uuid`,
    )
  )[0];
const clear = () => db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);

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
}, 120_000);

afterAll(() => w.stop());

describe('BC-6: a request that names the bot is owed to the master, whoever wrote it', () => {
  it('owes a project member her @babo request, and the team report too, as the receiver placed both (ISS-2193)', async () => {
    await clear();
    const room = await roomById(roomId);
    const { namespace } = await roomAuth(room as never);
    await db.execute(
      sql`INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
          VALUES ('rocketchat', ${namespace}, 'u-tuyen', ${w.ownerId}::uuid, 'chat_code')`,
    );
    try {
      const block = { voiced: { projects: [w.projectId], basis: 'only' } };
      await seedMember({
        thread: 'S1',
        text: 'it is on production already, what is wrong @babo',
        key: 'u-tuyen',
        at: ago(20 * 60 * MIN),
        input: { addressed: 'you' },
        output: block,
      });
      await seedMember({
        thread: 'S2',
        text: 'fixed, reporting back',
        key: 'u-tuyen',
        at: ago(20 * 60 * MIN),
        output: block,
      });
      expect((await roomMessagesOwed(w.projectId)).map((m) => m.thread)).toEqual(['S1', 'S2']);
    } finally {
      await db.execute(sql`DELETE FROM assistant_speaker_links WHERE external_id = 'u-tuyen'`);
    }
  });
});

describe('BC-11: what core recorded for a converted room is carried to the master, never dropped', () => {
  it('carries a fact older than the 2-hour bound onto the owed list instead of dropping it, and wakes the master', async () => {
    await clear();
    const id = await seedNote('N1', 'ISS-110 of the project reached production', ago(3 * 60 * MIN));
    await deliverWaiting(roomId);
    const after = await row(id);
    expect(after?.output).not.toHaveProperty('dropped');
    expect(after?.output?.voiced).toMatchObject({ projects: [w.projectId] });
    const owed = await roomMessagesOwed(w.projectId);
    expect(owed.map((m) => [m.thread, m.text, m.core])).toEqual([
      ['N1', 'ISS-110 of the project reached production', true],
    ]);
    const [wake] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pipeline_outbox WHERE type = 'roomAsk.asked' AND payload->>'askId' = ${id}`,
    );
    expect(wake?.n).toBe(1);
  });

  it('keeps it owed on every later read until a post in its thread answers it', async () => {
    await clear();
    await seedNote('N2', 'result of a followed item', ago(26 * 60 * MIN));
    await deliverWaiting(roomId);
    await deliverWaiting(roomId);
    expect(await roomMessagesOwed(w.projectId)).toHaveLength(1);
    await db.execute(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
          VALUES (${roomId}::uuid, ${w.projectId}::uuid, 'N2', 'routed', 'session', 'master_post', '{"text":"told her"}'::jsonb, now())`,
    );
    expect(await roomMessagesOwed(w.projectId)).toHaveLength(0);
  });
});

// a note the 2-hour bound dropped before core carried facts: the very write the old rule made
const dropByOldRule = (at: Date) =>
  dropWaitingBefore(roomId, at, at, 'it waited more than 2 hours with no turn answering it');
const wakes = async (id: string) =>
  (
    await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pipeline_outbox WHERE type = 'roomAsk.asked' AND payload->>'askId' = ${id}`,
    )
  )[0]?.n;

describe('BC-11: a fact an earlier drop closed is owed to the master after the fix', () => {
  it('owes a dropped note no post answered, wakes the master once, and owes it once however often it runs', async () => {
    await clear();
    const id = await seedNote('D1', 'ISS-1 of the project reached production', ago(5 * 60 * MIN));
    await dropByOldRule(ago(3 * 60 * MIN));
    expect(await roomMessagesOwed(w.projectId)).toHaveLength(0);
    expect(await carryDroppedNotesToMasters()).toEqual([id]);
    expect(await carryDroppedNotesToMasters()).toEqual([]);
    expect((await roomMessagesOwed(w.projectId)).map((m) => [m.thread, m.core])).toEqual([
      ['D1', true],
    ]);
    expect(await wakes(id)).toBe(1);
  });

  it('does not re-owe a dropped note a master post in its thread already answered', async () => {
    await clear();
    const id = await seedNote('D2', 'result of a followed item', ago(5 * 60 * MIN));
    await dropByOldRule(ago(3 * 60 * MIN));
    await db.execute(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
          VALUES (${roomId}::uuid, ${w.projectId}::uuid, 'D2', 'routed', 'session', 'master_post', '{"text":"told her"}'::jsonb, ${sqlTimestamp(ago(2 * 60 * MIN))})`,
    );
    expect(await carryDroppedNotesToMasters()).toEqual([]);
    expect(await roomMessagesOwed(w.projectId)).toHaveLength(0);
    expect(await wakes(id)).toBe(0);
  });
});

describe('BC-6, BC-11: a wait past 10 minutes is a fact on the record, once', () => {
  it('records one status-due fact per waiting message and none for a younger one', async () => {
    await clear();
    const old = await seedMember({
      thread: 'T1',
      text: 'a request that waited 11 minutes',
      key: 'u-a',
      at: ago(11 * MIN),
      output: { voiced: { projects: [w.projectId], basis: 'only' } },
    });
    const young = await seedMember({
      thread: 'T2',
      text: 'a request that waited 3 minutes',
      key: 'u-b',
      at: ago(3 * MIN),
      output: { voiced: { projects: [w.projectId], basis: 'only' } },
    });
    const owed = await roomMessagesOwed(w.projectId);
    expect(await recordStatusDue(owed)).toEqual([old]);
    expect(await recordStatusDue(owed)).toEqual([]);
    expect(young).not.toBe(old);
    const [n] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_actions WHERE tool = 'status_due' AND room_id = ${roomId}::uuid`,
    );
    expect(n?.n).toBe(1);
  });
});

// ISS-2288 c8 (ISS-1963 c1): a converted room's @babo request, with its master off, its box disconnected, or
// its master busy, is held and its project's master woken when the box is there to hear it; no room bot starts
describe('ISS-1963 c1: a request is held and its master woken whatever state the master is in', () => {
  const wakesFor = async (askId: string) =>
    rows<{ project: string }>(
      sql`SELECT payload->>'projectId' AS project FROM pipeline_outbox WHERE type = 'roomAsk.asked' AND payload->>'askId' = ${askId}`,
    );
  const request = (thread: string, text: string) =>
    seedMember({
      thread,
      text,
      key: 'u-lan',
      at: ago(5 * MIN),
      input: { addressed: 'you' },
      output: { voiced: { projects: [w.projectId], basis: 'only' } },
    });
  const noRoomBot = async () => {
    expect((await roomById(roomId))?.sessionId ?? null).toBeNull();
    expect(w.box.turns.filter((t) => t.event === 'agent:start')).toHaveLength(0);
  };
  const masterSession = async (status: 'running' | 'completed') => {
    const run = crypto.randomUUID();
    await db.execute(
      sql`INSERT INTO pipeline_runs (id, project_id, kind, status, started_at, metadata) VALUES (${run}::uuid, ${w.projectId}::uuid, 'system', 'running', now(), '{}'::jsonb)`,
    );
    await db.execute(
      sql`INSERT INTO agent_sessions (project_id, device_id, pipeline_run_id, kind, status, started_at) VALUES (${w.projectId}::uuid, ${w.box.deviceId}::uuid, ${run}::uuid, 'master', ${status}, now())`,
    );
  };
  const clearMasters = () =>
    db.execute(
      sql`DELETE FROM agent_sessions WHERE project_id = ${w.projectId}::uuid AND kind = 'master'`,
    );

  for (const state of ['off', 'disconnected', 'busy'] as const) {
    it(`holds the request and wakes this project's master when its master is ${state}`, async () => {
      await clear();
      await clearMasters();
      if (state === 'off') await masterSession('completed');
      if (state === 'busy') await masterSession('running');
      const id = await request(`R-${state}`, `@babo the import of ${state} failed again`);
      // the box comes online (after a disconnect, a restart, or with its master off or busy) and is told again
      await warmRoomsOfDevice(w.box.deviceId);
      expect((await roomMessagesOwed(w.projectId)).map((m) => m.id)).toEqual([id]);
      expect((await wakesFor(id)).map((r) => r.project)).toEqual([w.projectId]);
      await noRoomBot();
    });
  }

  it('wakes nobody once a post answered the request', async () => {
    await clear();
    const id = await request('R-done', '@babo is the import done?');
    await db.execute(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
          VALUES (${roomId}::uuid, ${w.projectId}::uuid, 'R-done', 'routed', 'session', 'master_post', ${JSON.stringify({ text: 'Done.', answers: [id] })}::jsonb, now())`,
    );
    await warmRoomsOfDevice(w.box.deviceId);
    expect(await wakesFor(id)).toEqual([]);
  });
});
