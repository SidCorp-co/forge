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
  if (process.env.B33_DUMP) {
    const out: string[] = [`# ${timing.queries}`];
    for (const [name, leg] of timing.legs) for (const [t, n] of leg.sent) out.push(`${name} x${n} ${t.replace(/\s+/g, ' ').slice(0, 220)}`);
    for (const [t, n] of timing.sent) out.push(`- x${n} ${t.replace(/\s+/g, ' ').slice(0, 220)}`);
    (await import('node:fs')).appendFileSync(process.env.B33_DUMP, `${out.join('\n')}\n`);
  }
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
    expect(many, `${many} statements with ${PEOPLE} more members, ${one} with the owner alone`).toBe(one);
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
});
