// @direct-test-of packages/core/src/execution-ports-cases.ts
// @direct-test-of packages/core/src/execution-ports-heard.ts
// @direct-test-of packages/core/src/support/master-voice-asked-open.ts
// @direct-test-of packages/core/src/support/master-voice-asked.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/own-threads.ts
// @direct-test-of packages/core/src/support/owed-reach.ts
// @direct-test-of packages/core/src/support/owner-wait-day.ts
// @direct-test-of packages/core/src/support/request-slips.ts
// @direct-test-of packages/core/src/support/master-voice-person.ts
// @direct-test-of packages/core/src/support/pushed-tree.ts
// @direct-test-of packages/core/src/conversations/receiver-reads.ts
// ISS-2304 r11: each step of the owed read answers behind every part beside it, so a room part sends side by side what rests on one answer.

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { newQueryTiming, withQueryTiming } from '../../src/db/query-timing.js';
import { withReadMemo } from '../../src/db/read-memo.js';
import { heardWithContext } from '../../src/execution-ports-heard.js';
import { ASKED_TOOL } from '../../src/support/master-voice-asked.js';
import { ownerWaitsPastADay } from '../../src/support/owner-wait-day.js';
import { OWNER_WAIT_TOOL } from '../../src/support/owner-wait-surface.js';
import { api } from '../helpers/api.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';
import { statementDepths } from '../helpers/statement-depth.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });

const ASKS = 8;
const ROOM_ASKS_STEPS = 8;
const OWNER_WAITS_STEPS = 2;
const REQUEST_SLIPS_STEPS = 6;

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

async function partSteps(part: string): Promise<number> {
  const d = await statementDepths(async () => {
    const res = await api(w.owner, 'GET', `/api/projects/${w.projectId}/masters/owed`);
    expect(res.status, JSON.stringify(res.body).slice(0, 400)).toBe(200);
  });
  return d.parts.get(part) ?? 0;
}

async function roomAsksSteps(): Promise<{ steps: number; asks: number }> {
  let asks = 0;
  const d = await statementDepths(async () => {
    const res = await api(w.owner, 'GET', `/api/projects/${w.projectId}/masters/owed`);
    expect(res.status, JSON.stringify(res.body).slice(0, 400)).toBe(200);
    asks = JSON.stringify(res.body).split('an ask of the desk').length - 1;
  });
  return { steps: d.parts.get('owed-room-asks') ?? 0, asks };
}

describe("the room parts of a master's owed read", () => {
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

  it('reads the project and its document beside the owner waits it surfaced, never a step after them', async () => {
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
      VALUES (${roomId}::uuid, ${w.projectId}::uuid, 'th-wait', 'reply', 'core', ${OWNER_WAIT_TOOL},
              jsonb_build_object('wait', 'question:none', 'for', ${w.projectId}::text),
              now() - interval '2 days')`);
    const steps = await partSteps('owed-owner-waits');
    expect(steps, `the owner waits took ${steps} steps`).toBeLessThanOrEqual(OWNER_WAITS_STEPS);
  });

  it('reads the rooms, persons, reactions and answers of a slipped request side by side', async () => {
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, created_at)
      VALUES (${roomId}::uuid, ${w.projectId}::uuid, 'th-slip', 'message_in', 'member', 'u-lan', 'Lan',
              jsonb_build_object('text', 'When does the order desk show my refund?'),
              jsonb_build_object('voiced', jsonb_build_object('projects', jsonb_build_array(${w.projectId}::text))),
              'msg-slip', now() - interval '3 hours')`);
    const steps = await partSteps('owed-request-slips');
    expect(steps, `the request slips took ${steps} steps`).toBeLessThanOrEqual(REQUEST_SLIPS_STEPS);
  });
});

/** The statements one read sends, composed in its own read memo as the owed read composes it. */
async function statementsOf(read: () => Promise<unknown>): Promise<number> {
  const timing = newQueryTiming();
  await withQueryTiming(timing, () => withReadMemo(read));
  return timing.queries;
}

// ISS-2304 round 15: a part read once per person or per thread grows with the project; each is one set read
const PEOPLE = 6;
const THREADS = 8;

describe('the owner waits and the heard threads, read as sets', () => {
  it('reads every person who may owe a wait in the statements of one', async () => {
    const caseId = await w.ownerCase('Ship the refund page');
    await db.execute(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
      VALUES (${roomId}::uuid, ${w.projectId}::uuid, 'th-case', 'reply', 'core', ${OWNER_WAIT_TOOL},
              jsonb_build_object('wait', 'case:' || ${caseId}::text, 'for', ${w.projectId}::text),
              now() - interval '2 days')`);
    const one = await statementsOf(() => ownerWaitsPastADay(w.projectId));
    for (let i = 0; i < PEOPLE; i++) {
      const u = await createTestUser({ verified: true });
      await addProjectMember(w.projectId, u.id, 'member');
    }
    const many = await statementsOf(() => ownerWaitsPastADay(w.projectId));
    expect(
      many,
      `${many} statements with ${PEOPLE} more members, ${one} with the owner alone`,
    ).toBe(one);
  });

  it('reads every listed thread and its linked records in the statements of one', async () => {
    const seed = async (from: number, to: number) => {
      await db.execute(sql`
        INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, created_at)
        SELECT ${roomId}::uuid, ${w.projectId}::uuid, 'th-heard-' || g, 'message_in', 'member', 'u-' || g, 'Lan ' || g,
               jsonb_build_object('text', 'Where is order ' || g || '?'),
               jsonb_build_object('voiced', jsonb_build_object('projects', jsonb_build_array(${w.projectId}::text))),
               'msg-heard-' || g, now() - g * interval '1 minute'
          FROM generate_series(${from}::int, ${to}::int) g`);
      await db.execute(sql`
        WITH fb AS (
          INSERT INTO feedback (project_id, fb_seq, kind, title, body, where_seen, reported_by, reporter_agency)
          SELECT ${w.projectId}::uuid, 900 + g, 'bug', 'Order ' || g || ' is late', 'heard in th-heard-' || g, 'The order desk', ${w.ownerId}::uuid, 'human'
            FROM generate_series(${from}::int, ${to}::int) g
          RETURNING id, body
        )
        INSERT INTO support_feedback_links (feedback_id, room_id, project_id, thread, last_phase)
        SELECT fb.id, ${roomId}::uuid, ${w.projectId}::uuid, substring(fb.body FROM 'th-heard-[0-9]+'), 'new'
          FROM fb`);
    };
    await seed(1, 1);
    const one = await statementsOf(() => heardWithContext(w.projectId));
    await seed(2, THREADS);
    const many = await statementsOf(() => heardWithContext(w.projectId));
    expect(many, `${many} statements for ${THREADS} heard threads, ${one} for one`).toBe(one);
  });

  // ISS-2304 round 16: each heard thread is its own conversation, and its placed messages' trees were read a conversation at a time
  it('reads the placed trees of every listed thread in the statements of one', async () => {
    await db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
    const seed = async (from: number, to: number) => {
      for (let g = from; g <= to; g++) {
        const [c] = await rows<{ id: string }>(
          sql`INSERT INTO conversations (adapter, external_id, shape) VALUES ('rocketchat', ${`placed-${g}-${Date.now()}`}, 'group') RETURNING id`,
        );
        const [m] = await rows<{ id: string }>(
          sql`INSERT INTO conversation_messages (conversation_id, seq, role, content, external_id, author_key)
              VALUES (${c?.id}::uuid, 1, 'user', ${`Where is order ${g}?`}, ${`msg-placed-${g}`}, ${`u-${g}`}) RETURNING id`,
        );
        const [root] = await rows<{ id: string }>(
          sql`INSERT INTO conversation_nodes (conversation_id, kind, state, statement, visibility, born_message_id, project_id)
              VALUES (${c?.id}::uuid, 'fact', 'open', ${`Order ${g}`}, 'group', ${m?.id}::uuid, ${w.projectId}::uuid) RETURNING id`,
        );
        const [ask] = await rows<{ id: string }>(
          sql`INSERT INTO conversation_nodes (conversation_id, kind, state, statement, visibility, born_message_id, project_id, parent_id)
              VALUES (${c?.id}::uuid, 'question', 'open', ${`Where is order ${g}?`}, 'group', ${m?.id}::uuid, ${w.projectId}::uuid, ${root?.id}::uuid) RETURNING id`,
        );
        await db.execute(
          sql`INSERT INTO conversation_placements (conversation_id, message_id, revision, ord, act, node_id, fingerprint)
              VALUES (${c?.id}::uuid, ${m?.id}::uuid, 1, 0, 'open', ${ask?.id}::uuid, 'x')`,
        );
        // each room speaks for the project and holds an ask of its own, no other room's to read
        await db.execute(sql`
          INSERT INTO conversation_participants (conversation_id, kind, user_id, project_id)
          VALUES (${c?.id}::uuid, 'handle', ${w.ownerId}::uuid, ${w.projectId}::uuid)`);
        await db.execute(sql`
          INSERT INTO conversation_asks (conversation_id, project_id, person_key, subject, subject_key, statement, state, visibility)
          VALUES (${c?.id}::uuid, ${w.projectId}::uuid, ${`rc:u-${g}`}, 'Order date', ${`order-${g}`}, ${`When does order ${g} ship?`}, 'sent', 'group')`);
        await db.execute(sql`
          INSERT INTO support_actions (room_id, project_id, conversation_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, created_at)
          VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${c?.id}::uuid, ${`th-placed-${g}`}, 'message_in', 'member', ${`u-${g}`}, ${`Lan ${g}`},
                  jsonb_build_object('text', ${`Where is order ${g}?`}::text),
                  jsonb_build_object('voiced', jsonb_build_object('projects', jsonb_build_array(${w.projectId}::text))),
                  ${`msg-placed-${g}`}, now() - ${g} * interval '1 minute')`);
      }
    };
    await seed(1, 1);
    const read = async () => {
      let trees = 0;
      let asks = 0;
      const statements = await statementsOf(async () => {
        const heard = JSON.stringify(await heardWithContext(w.projectId));
        trees = heard.split('"path":[{').length - 1;
        asks = heard.split('ship?').length - 1;
      });
      return { statements, trees, asks };
    };
    const one = await read();
    expect(one.trees, 'the one thread reads its placed message on its tree').toBe(1);
    await seed(2, THREADS);
    const many = await read();
    expect(many.trees, 'every thread reads its placed message on its tree').toBe(THREADS);
    expect(many.asks, "each thread reads its own room's ask, never another room's").toBe(THREADS);
    expect(
      many.statements,
      `${many.statements} statements for ${THREADS} threads with placed trees, ${one.statements} for one`,
    ).toBe(one.statements);
  });
});
