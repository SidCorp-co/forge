import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { CONVERSATION_AGENT_MARKER } from '../../src/conversations/conversation-agent-meta.js';
import { db } from '../../src/db/client.js';
import {
  onReceiverEnded,
  RECEIVER_TRIES,
  RECEIVER_WAIT_MS,
  receiveOwed,
} from '../../src/support/receiver.js';
import { BACKLOG_TRIES } from '../../src/support/receiver-backlog.js';
import { REPLACE_TRIES } from '../../src/support/receiver-retry.js';
import { api } from '../helpers/api.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { placeEach } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/receiver.ts
// @direct-test-of packages/core/src/support/receiver-retry.ts
// @direct-test-of packages/core/src/support/receiver-backlog.ts
// @direct-test-of packages/core/src/support/receiver-cause.ts
// @direct-test-of packages/core/src/conversations/conversation-agent-read.ts
//
// ISS-2190: a message whose receiver did not start is retried when a box frees and given up only after the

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

async function plantRunning(agoSeconds: number): Promise<void> {
  await db.transaction(async (tx) => {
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

// A turn's end receives the channel again 250 ms later (`receiver.ts:onReceiverEnded`). `receiveOwed` run at
// a later clock beside it reads its claim as overdue and starts a second turn on the one session.
async function quiet(): Promise<void> {
  const busy = async () =>
    (
      await rows<{ n: number }>(sql`
        SELECT (SELECT count(*) FROM agent_sessions s,
                  jsonb_array_elements(s.metadata -> ${CONVERSATION_AGENT_MARKER}::text -> 'receiver' -> 'log') t
                 WHERE s.project_id = ${w.projectId}::uuid AND t ->> 'endedAt' IS NULL)::int
             + (SELECT count(*) FROM support_actions
                 WHERE project_id = ${w.projectId}::uuid
                   AND output -> 'receiver' ->> 'state' = 'receiving')::int AS n`)
    )[0]?.n;
  await expect.poll(busy, { timeout: 20_000 }).toBe(0);
  await new Promise((done) => setTimeout(done, 500));
  await expect.poll(busy, { timeout: 20_000 }).toBe(0);
}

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
  await quiet();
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
    await expect
      .poll(
        async () => {
          const row = await stateOf(thread, 'dead session');
          return row?.state === 'placed' || Boolean(row?.cause);
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    await quiet();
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
      answers: [row?.id],
    });
    expect(said.status, JSON.stringify(said.body)).toBeLessThan(300);
    await receiveOwed();
    expect((await stateOf(thread, 'answered later'))?.state).toBe('placed');
  });
});

// the failure a later post does not settle, and the failure that leads to another placement (ISS-2190)
async function plantFailed(thread: string, text: string, replaced: number): Promise<string> {
  const [src] = await rows<{ id: string }>(
    sql`SELECT id FROM support_actions WHERE kind = 'message_in' AND thread = ${thread} ORDER BY created_at LIMIT 1`,
  );
  const [made] = await rows<{ id: string }>(sql`
    INSERT INTO support_actions (room_id, project_id, conversation_id, thread, kind, actor_kind, actor_key, input, output, external_id)
    SELECT room_id, project_id, conversation_id, thread, kind, actor_kind, actor_key,
           jsonb_set(input, '{text}', to_jsonb(${text}::text)),
           ${JSON.stringify({ receiver: { state: 'failed', attempt: 2, at: new Date(Date.now() - 10 * 60_000).toISOString(), replaced } })}::jsonb,
           ${`planted-${text}`}
      FROM support_actions WHERE id = ${src?.id}::uuid
    RETURNING id`);
  return String(made?.id);
}

describe('a failed message is settled only by a fact that settles it (ISS-2190)', () => {
  it('stays failed under a master post that names nothing it owes, and is placed once a post names it', async () => {
    const thread = await chat.say(chat.bob, 'names only message');
    await expect
      .poll(async () => (await stateOf(thread, 'names only'))?.state, { timeout: 20_000 })
      .toBe('placed');
    const id = await plantFailed(thread, 'spent failure', 2);
    // no earlier message of the thread was placed on the poster's project, so only a name can settle it
    await db.execute(
      sql`UPDATE support_actions SET output = output - 'voiced' WHERE kind = 'message_in' AND thread = ${thread} AND id <> ${id}::uuid`,
    );
    const post = (answers?: string[]) =>
      api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, {
        rid: chat.rid,
        thread,
        text: 'A post about something else.',
        ...(answers ? { answers } : {}),
      });
    expect((await post()).status).toBeLessThan(300);
    await receiveOwed();
    expect((await stateOf(thread, 'spent failure'))?.state).toBe('failed');
    expect((await post([id])).status).toBeLessThan(300);
    await receiveOwed();
    expect((await stateOf(thread, 'spent failure'))?.state).toBe('placed');
  });
});

describe('a failure leads to another placement (ISS-2190)', () => {
  it('puts a failed, unsettled message back to the receiver, and marks it exhausted after the limit with a visible record', async () => {
    const thread = await chat.say(chat.bob, 'retry source message');
    await expect
      .poll(async () => (await stateOf(thread, 'retry source'))?.state, { timeout: 20_000 })
      .toBe('placed');
    const first = await plantFailed(thread, 'back again', 0);
    await receiveOwed();
    const [after] = await rows<{ replaced: string | null; attempt: string | null }>(
      sql`SELECT output->'receiver'->>'replaced' AS replaced, output->'receiver'->>'attempt' AS attempt FROM support_actions WHERE id = ${first}::uuid`,
    );
    expect(after?.replaced).toBe('1');
    const spent = await plantFailed(thread, 'out of tries', 2);
    await receiveOwed();
    const [done] = await rows<{ state: string; exhausted: string | null }>(
      sql`SELECT output->'receiver'->>'state' AS state, output->'receiver'->>'exhausted' AS exhausted FROM support_actions WHERE id = ${spent}::uuid`,
    );
    expect(done).toEqual({ state: 'failed', exhausted: 'true' });
    const [record] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_actions WHERE tool = 'receiver_failed' AND output->>'code' = 'RECEIVER_RETRIES_SPENT' AND input::text LIKE ${`%${spent}%`}`,
    );
    expect(record?.n).toBe(1);
  });
});

describe('a master post names its session (ISS-2190)', () => {
  it('records the master session of its author and project on the row', async () => {
    const thread = await chat.say(chat.bob, 'who posted message');
    await expect
      .poll(async () => (await stateOf(thread, 'who posted'))?.state, { timeout: 20_000 })
      .toBe('placed');
    const run = crypto.randomUUID();
    await db.execute(sql`
      INSERT INTO pipeline_runs (id, project_id, kind, status, created_at, started_at, metadata)
      VALUES (${run}::uuid, ${w.projectId}::uuid, 'system', 'running', now(), now(), '{}'::jsonb)`);
    const [made] = await rows<{ id: string }>(sql`
      INSERT INTO agent_sessions (project_id, user_id, pipeline_run_id, kind, status)
      VALUES (${w.projectId}::uuid, ${w.ownerId}::uuid, ${run}::uuid, 'master', 'running') RETURNING id`);
    const said = await api(w.owner, 'POST', `/api/projects/${w.projectId}/support/master-posts`, {
      rid: chat.rid,
      thread,
      text: 'Posted by the master.',
    });
    expect(said.status, JSON.stringify(said.body)).toBeLessThan(300);
    const [row] = await rows<{ session_id: string | null }>(
      sql`SELECT session_id FROM support_actions WHERE tool = 'master_post' AND thread = ${thread} ORDER BY created_at DESC LIMIT 1`,
    );
    expect(row?.session_id).toBe(made?.id);
  });
});

describe('ISS-2111 c14: a quiet thread’s unplaced messages reach a receiver turn until placed or marked', () => {
  const markOf = async (id: string) =>
    (
      await rows<{ state: string | null; tries: string | null; backlog: string | null }>(
        sql`SELECT output->'receiver'->>'state' AS state, output->'receiver'->>'backlogTries' AS tries,
                   output->'receiver'->>'backlog' AS backlog
              FROM support_actions WHERE id = ${id}::uuid`,
      )
    )[0];
  const settledOf = async (id: string) =>
    expect
      .poll(async () => (await markOf(id))?.state ?? '', { timeout: 20_000 })
      .not.toMatch(/^(queued|pending|receiving)$/);

  async function leftUnplaced(text: string): Promise<string> {
    w.box.receiverModel = async () => {};
    const thread = await chat.say(chat.bob, text);
    await expect
      .poll(async () => (await stateOf(thread, text))?.id, { timeout: 20_000 })
      .toBeTruthy();
    const row = await stateOf(thread, text);
    await settledOf(String(row?.id));
    await db.execute(sql`
      UPDATE support_actions SET created_at = now() - interval '3 hours',
             output = jsonb_set(output, '{receiver,at}', to_jsonb(${new Date(Date.now() - 3_600_000).toISOString()}::text))
       WHERE id = ${row?.id}::uuid`);
    return String(row?.id);
  }

  it('offers an old unplaced message of a quiet thread again, and it is placed', async () => {
    const id = await leftUnplaced('quiet backlog message');
    w.box.receiverModel = placeEach;
    await receiveOwed();
    await expect.poll(async () => (await markOf(id))?.state, { timeout: 20_000 }).toBe('placed');
    const [placed] = await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM conversation_placements p
        JOIN conversation_messages cm ON cm.id = p.message_id
        JOIN support_actions m ON m.conversation_id = cm.conversation_id AND m.external_id = cm.external_id
       WHERE m.id = ${id}::uuid`);
    expect(placed?.n).toBeGreaterThan(0);
  });

  it('offers no message older than the backlog horizon, so a deploy does not replay a room history', async () => {
    const id = await leftUnplaced('history from before the horizon');
    await db.execute(
      sql`UPDATE support_actions SET created_at = now() - interval '3 days' WHERE id = ${id}::uuid`,
    );
    w.box.receiverModel = placeEach;
    await receiveOwed();
    const mark = await markOf(id);
    expect(mark?.tries).toBeNull();
    expect(mark?.backlog).toBeNull();
  });

  it('FB-1577: offered while the receiver is busy, an old message spends no try and is placed once it frees', async () => {
    const id = await leftUnplaced('busy receiver backlog message');
    w.box.receiverModel = placeEach;
    await plantRunning(1);
    for (let k = 1; k <= BACKLOG_TRIES; k++) {
      await receiveOwed(owedAt(k * (WAIT_MIN + 1)));
      await expect.poll(async () => (await markOf(id))?.state, { timeout: 20_000 }).toBe('pending');
    }
    expect((await markOf(id))?.backlog).toBeNull();
    expect((await markOf(id))?.tries).toBe('0');
    await free();
    await receiveOwed(owedAt((BACKLOG_TRIES + 1) * (WAIT_MIN + 1)));
    await expect.poll(async () => (await markOf(id))?.state, { timeout: 20_000 }).toBe('placed');
    const [record] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_actions WHERE tool = 'receiver_backlog' AND input::text LIKE ${`%${id}%`}`,
    );
    expect(record?.n).toBe(0);
  });

  it('marks it out of the backlog with a record after its tries, and offers it no more', async () => {
    const id = await leftUnplaced('never placed backlog message');
    for (let k = 1; k <= BACKLOG_TRIES; k++) {
      await receiveOwed(owedAt(k * (WAIT_MIN + 1)));
      await settledOf(id);
      expect((await markOf(id))?.tries).toBe(String(k));
    }
    await receiveOwed(owedAt((BACKLOG_TRIES + 1) * (WAIT_MIN + 1)));
    expect((await markOf(id))?.backlog).toBe('marked');
    const [record] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_actions WHERE tool = 'receiver_backlog' AND output->>'code' = 'RECEIVER_BACKLOG_MARKED' AND input::text LIKE ${`%${id}%`}`,
    );
    expect(record?.n).toBe(1);
    await receiveOwed(owedAt((BACKLOG_TRIES + 2) * (WAIT_MIN + 1)));
    expect((await markOf(id))?.tries).toBe(String(BACKLOG_TRIES));
  });
});

// ISS-2288 c184 (FB-1932): a turn refused for the subscription read `(unclassified)`, and each failed turn spent the
// messages' tries, so after a long outage they were marked out and never placed once the receiver answered again.
describe('ISS-2288 c184: a turn that failed as a whole is the receiver’s outage, not its messages’', () => {
  const REFUSED =
    "Claude Code can't use your Claude subscription, usually because your organization's payment is past due";

  it('records the cause in the box’s words and marks the message down', async () => {
    const thread = await chat.say(chat.bob, 'outage source message');
    await expect
      .poll(async () => (await stateOf(thread, 'outage source'))?.state, { timeout: 20_000 })
      .toBe('placed');
    const id = await plantFailed(thread, 'outage cause', 0);
    await db.execute(
      sql`UPDATE support_actions SET output = jsonb_set(output, '{receiver,state}', '"receiving"') WHERE id = ${id}::uuid`,
    );
    const [row] = await rows<{ room_id: string; conversation_id: string }>(
      sql`SELECT room_id, conversation_id FROM support_actions WHERE id = ${id}::uuid`,
    );
    await onReceiverEnded({
      sessionId: crypto.randomUUID(),
      conversationId: String(row?.conversation_id),
      receiver: { roomId: String(row?.room_id), actions: [id] },
      status: 'failed',
      failureReason: 'unclassified',
      failureDetail: REFUSED,
    });
    const [after] = await rows<{ state: string; down: string | null }>(
      sql`SELECT output->'receiver'->>'state' AS state, output->'receiver'->>'down' AS down FROM support_actions WHERE id = ${id}::uuid`,
    );
    expect(after).toEqual({ state: 'failed', down: 'true' });
    const [record] = await rows<{ cause: string }>(
      sql`SELECT output->>'cause' AS cause FROM support_actions WHERE tool = 'receiver_failed' AND input::text LIKE ${`%${id}%`}`,
    );
    expect(record?.cause).toContain('(provider_subscription_disabled)');
    expect(record?.cause).toContain("can't use your Claude subscription");
    expect(record?.cause).not.toContain('unclassified');
  });

  it('puts a down message back past the replace limit, and it is placed once the receiver answers', async () => {
    const thread = await chat.say(chat.bob, 'owed through outage');
    await expect
      .poll(async () => (await stateOf(thread, 'owed through outage'))?.state, { timeout: 20_000 })
      .toBe('placed');
    const row = await stateOf(thread, 'owed through outage');
    await db.execute(sql`DELETE FROM conversation_placements WHERE message_id IN (
      SELECT cm.id FROM conversation_messages cm
        JOIN support_actions m ON m.conversation_id = cm.conversation_id AND m.external_id = cm.external_id
       WHERE m.id = ${row?.id}::uuid)`);
    const down = {
      state: 'failed',
      attempt: RECEIVER_TRIES,
      at: new Date(Date.now() - 10 * 60_000).toISOString(),
      replaced: REPLACE_TRIES,
      down: true,
    };
    await db.execute(
      sql`UPDATE support_actions SET output = jsonb_set(output, '{receiver}', ${JSON.stringify(down)}::jsonb) WHERE id = ${row?.id}::uuid`,
    );
    await receiveOwed();
    await expect
      .poll(async () => (await stateOf(thread, 'owed through outage'))?.state, { timeout: 20_000 })
      .toBe('placed');
    const [done] = await rows<{ exhausted: string | null }>(
      sql`SELECT output->'receiver'->>'exhausted' AS exhausted FROM support_actions WHERE id = ${row?.id}::uuid`,
    );
    expect(done?.exhausted).toBeNull();
  });
});
