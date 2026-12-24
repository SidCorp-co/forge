import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { CONVERSATION_AGENT_MARKER } from '../../src/conversations/conversation-agent-meta.js';
import { db } from '../../src/db/client.js';
import { RECEIVER_TRIES, RECEIVER_WAIT_MS, receiveOwed } from '../../src/support/receiver.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { placeEach } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/receiver.ts
// @direct-test-of packages/core/src/support/receiver-retry.ts
// @direct-test-of packages/core/src/conversations/conversation-agent-read.ts
//
// ISS-2190: a message whose receiver did not start is retried when a box frees and given up only after the
// try limit's worth of waits; a session still marked running with a dead beat holds no box; a failed message
// answered later no longer reads unplaced. Planted on real sessions, the receiver's model scripted.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

const stateOf = async (thread: string, text: string) =>
  (
    await rows<{ id: string; state: string | null; cause: string | null }>(
      sql`SELECT id, output->'receiver'->>'state' AS state, output->'receiver'->>'cause' AS cause
            FROM support_actions
           WHERE kind = 'message_in' AND thread = ${thread} AND input::text LIKE ${`%${text}%`}
           ORDER BY created_at DESC LIMIT 1`,
    )
  )[0];

/** The channel's receiver session, marked running with its last beat `ago` seconds old. */
async function plantRunning(agoSeconds: number): Promise<void> {
  await db.transaction(async (tx) => {
    // the test's own plant, written under the kernel's transaction marker as a migration's would be
    await tx.execute(sql`SELECT set_config('forge.kernel_txn', txid_current()::text, true)`);
    await tx.execute(sql`
    UPDATE agent_sessions
       SET status = 'running', failure_reason = NULL,
           last_heartbeat_at = now() - make_interval(secs => ${agoSeconds}),
           started_at = now() - make_interval(secs => ${agoSeconds}),
           updated_at = now() - make_interval(secs => ${agoSeconds})
     WHERE project_id = ${w.projectId}::uuid
       AND metadata -> ${CONVERSATION_AGENT_MARKER}::text -> 'receiver' IS NOT NULL`);
  });
}

const free = () =>
  db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('forge.kernel_txn', txid_current()::text, true)`);
    await tx.execute(sql`
    UPDATE agent_sessions SET status = 'completed'
     WHERE project_id = ${w.projectId}::uuid
       AND metadata -> ${CONVERSATION_AGENT_MARKER}::text -> 'receiver' IS NOT NULL`);
  });

const owedAt = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const WAIT_MIN = RECEIVER_WAIT_MS / 60_000;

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
}, 120_000);

let primed = false;

afterAll(() => w.stop());

beforeEach(async () => {
  w.box.receiverModel = placeEach;
  if (!primed) {
    primed = true;
    const first = await chat.say(chat.bob, 'prime the receiver session');
    await expect
      .poll(async () => (await stateOf(first, 'prime the receiver'))?.state, { timeout: 20_000 })
      .toBe('placed');
  }
  await free();
});

describe('a message whose receiver did not start (ISS-2190)', () => {
  it('waits past one wait for a box that is busy, and is placed once the box frees', async () => {
    await plantRunning(1);
    const thread = await chat.say(chat.bob, 'short gap message');
    await expect
      .poll(async () => (await stateOf(thread, 'short gap'))?.cause ?? '', { timeout: 20_000 })
      .toMatch(/^in-flight/);
    await receiveOwed(owedAt(WAIT_MIN + 1));
    expect((await stateOf(thread, 'short gap'))?.state).toBe('pending');
    await free();
    await receiveOwed(owedAt(WAIT_MIN + 1));
    await expect
      .poll(async () => (await stateOf(thread, 'short gap'))?.state, { timeout: 20_000 })
      .toBe('placed');
  });

  it('is given up only after the try limit’s worth of waits', async () => {
    await plantRunning(1);
    const thread = await chat.say(chat.bob, 'never frees message');
    await expect
      .poll(async () => (await stateOf(thread, 'never frees'))?.cause ?? '', { timeout: 20_000 })
      .toMatch(/^in-flight/);
    await receiveOwed(owedAt(WAIT_MIN * RECEIVER_TRIES + 1));
    expect((await stateOf(thread, 'never frees'))?.state).toBe('failed');
  });

  it('is not held by a session still marked running whose beat is long dead', async () => {
    await plantRunning(30 * 60);
    const thread = await chat.say(chat.bob, 'dead session message');
    await receiveOwed(owedAt(WAIT_MIN + 1));
    await expect
      .poll(async () => (await stateOf(thread, 'dead session'))?.state, { timeout: 20_000 })
      .toBe('placed')
      .catch((e) =>
        stateOf(thread, 'dead session').then((r) =>
          Promise.reject(new Error(JSON.stringify(r) + e)),
        ),
      );
  });
});

describe('a failed message answered later', () => {
  it('no longer reads unplaced once its thread has an answer', async () => {
    const thread = await chat.say(chat.bob, 'answered later message');
    await expect
      .poll(async () => (await stateOf(thread, 'answered later'))?.state, { timeout: 20_000 })
      .toBe('placed');
    const row = await stateOf(thread, 'answered later');
    // a message the receiver failed and never placed: no tree message behind it
    await db.execute(sql`
      UPDATE support_actions
         SET output = jsonb_set(output, '{receiver,state}', '"failed"'), conversation_id = NULL, external_id = NULL
       WHERE id = ${row?.id}::uuid`);
    await receiveOwed();
    expect((await stateOf(thread, 'answered later'))?.state).toBe('failed');
    const said = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, {
      rid: chat.rid,
      thread,
      text: 'Here is the answer.',
    });
    expect(said.status, JSON.stringify(said.body)).toBeLessThan(300);
    await receiveOwed();
    expect((await stateOf(thread, 'answered later'))?.state).toBe('placed');
  });
});
