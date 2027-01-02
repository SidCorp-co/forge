import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token and the product API's credential are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

// @direct-test-of packages/core/src/support/inbound.ts
// @direct-test-of packages/core/src/lib/db-errors.ts
//
// ISS-2288 c181 (FB-1922): a member's message was refused 40P01 on the row lock of its thread's
// conversation. Its `message_in` row's foreign key took a shared lock on that row before the append
// asked for it FOR UPDATE, so two writers of one thread each held the shared lock and waited on the
// other; and nothing ran the aborted write again. Planted on this Postgres: two replies of one thread
// held after their action row is written, and a 40P01 raised on the first try or on every try.

const plant = vi.hoisted(() => ({
  /** Hold each `message_in` written inside a transaction until this many arrived, or the wait ran out. */
  holdFor: 0,
  /** `message_in` writes begun inside a transaction, a retried one counted per try. */
  began: 0,
  arrived: 0,
  /** A message id whose `message_in` write raises `code` (40P01 where unsaid), and on how many tries. */
  failing: null as null | { id: string; tries: number; code?: string },
  tried: 0,
  received: 0,
}));

vi.mock('../../src/support/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/support/store.js')>();
  const { sql: q } = await import('drizzle-orm');
  return {
    ...real,
    insertAction: async (...args: Parameters<typeof real.insertAction>) => {
      const [row, tx] = args;
      const message = row.externalId ?? '';
      if (row.kind === 'message_in' && tx) plant.began += 1;
      if (row.kind === 'message_in' && tx && plant.failing && message === plant.failing.id) {
        plant.tried += 1;
        if (plant.tried <= plant.failing.tries) {
          const code = plant.failing.code ?? '40P01';
          await tx.execute(
            q.raw(
              `DO $$ BEGIN RAISE EXCEPTION 'planted ${code}' USING ERRCODE = '${code}'; END $$`,
            ),
          );
        }
      }
      const out = await real.insertAction(...args);
      if (row.kind === 'message_in' && tx && plant.holdFor > 0) {
        plant.arrived += 1;
        const until = Date.now() + 2_500;
        while (plant.arrived < plant.holdFor && Date.now() < until) {
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      return out;
    },
  };
});

vi.mock('../../src/support/receiver.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/support/receiver.js')>();
  return {
    ...real,
    receiveChannel: async () => {
      plant.received += 1;
    },
  };
});

import type { RocketChatIncomingMessage } from '../../src/integrations/rocketchat/index.js';
import { buildRoutes } from '../../src/integrations/rocketchat/index.js';
import { handleSupportMessage } from '../../src/support/inbound.js';
import { rows } from '../helpers/factories.js';
import { SupportWorld } from '../helpers/support-world.js';

const w = new SupportWorld();
let seq = 0;

beforeAll(async () => {
  await w.start();
  await w.bind();
}, 120_000);

afterAll(() => w.stop());

beforeEach(() => {
  Object.assign(plant, { holdFor: 0, began: 0, arrived: 0, failing: null, tried: 0, received: 0 });
});

const messageOf = (text: string, tmid?: string): RocketChatIncomingMessage => {
  seq += 1;
  const id = `c181-${Date.now()}-${seq}`;
  return {
    id,
    rid: w.chat.rid,
    text,
    userId: w.chat.alice.userId,
    username: w.chat.alice.username,
    ts: new Date().toISOString(),
    isSystem: false,
    isEdited: false,
    images: [],
    mentions: [],
    ...(tmid ? { tmid, replyToId: tmid } : {}),
  };
};

async function take(m: RocketChatIncomingMessage): Promise<void> {
  const route = (await buildRoutes(w.rcConnectionId)).get(w.chat.rid);
  if (!route) throw new Error('the world bound no route for its room');
  await handleSupportMessage({
    connectionId: w.rcConnectionId,
    ac: { botUserId: 'the-bot' },
    route,
    m,
    shape: 'group',
  });
}

const listed = (ids: string[]) =>
  sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );

const recorded = (ids: string[]) =>
  rows<{ kind: string; tool: string | null; message: string; code: string | null }>(sql`
    SELECT kind, tool, COALESCE(external_id, input->>'message') AS message, output->>'code' AS code
      FROM support_actions
     WHERE project_id = ${w.projectId}::uuid
       AND (external_id IN (${listed(ids)}) OR input->>'message' IN (${listed(ids)}))
     ORDER BY kind, message`);

describe('ISS-2288 c181: a member message is never refused because another write met its thread', () => {
  it('two replies of one thread written at the same moment are both recorded, neither refused', async () => {
    const opener = messageOf('The invoice run stopped');
    await take(opener);
    const a = messageOf('It says locked', opener.id);
    const b = messageOf('Since 9 this morning', opener.id);
    Object.assign(plant, { holdFor: 2, began: 0 });
    await Promise.all([take(a), take(b)]);
    // the row is locked before either action is written, so neither deadlocked and was run again
    expect(plant.began).toBe(2);
    expect(await recorded([a.id, b.id])).toEqual([
      { kind: 'message_in', tool: null, message: a.id, code: null },
      { kind: 'message_in', tool: null, message: b.id, code: null },
    ]);
    const held = await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM conversation_messages WHERE external_id IN (${listed([a.id, b.id])})`);
    expect(held[0]?.n).toBe(2);
  });

  it('a 40P01 on the first try is run again: one message_in, no message_unhandled, one hand-off', async () => {
    const m = messageOf('The export is blank');
    plant.failing = { id: m.id, tries: 1 };
    await take(m);
    expect(plant.tried).toBe(2);
    expect(await recorded([m.id])).toEqual([
      { kind: 'message_in', tool: null, message: m.id, code: null },
    ]);
    expect(plant.received).toBe(1);
  });

  it('a 40P01 on every try leaves one message_unhandled naming 40P01, after three tries', async () => {
    const m = messageOf('Still blank');
    plant.failing = { id: m.id, tries: 99 };
    await take(m);
    expect(plant.tried).toBe(3);
    expect(await recorded([m.id])).toEqual([
      { kind: 'refused', tool: 'message_unhandled', message: m.id, code: '40P01' },
    ]);
    expect(plant.received).toBe(0);
  });

  it('any other error is refused at once, tried once', async () => {
    const m = messageOf('And now?');
    plant.failing = { id: m.id, tries: 99, code: '23514' };
    await take(m);
    expect(plant.tried).toBe(1);
    expect(await recorded([m.id])).toEqual([
      { kind: 'refused', tool: 'message_unhandled', message: m.id, code: '23514' },
    ]);
  });
});
