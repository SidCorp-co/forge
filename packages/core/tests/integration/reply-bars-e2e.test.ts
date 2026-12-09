import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token is sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { barBreaches, readRoomReplyMetrics } from '../../src/support/reply-metrics.js';
import { AgentWorld } from '../helpers/support-agent-world.js';

// @direct-test-of packages/core/src/support/reply-metrics.ts
//
// ISS-1534 (owner 2026-12-03): the per-room reply figures are counted in the database from the reply
// rows, and only numbers come back. Over the real support_actions table and the real regex, the planted
// rows a room agent's bad day leaves: one person answered four times in four minutes, a reply opening on
// the ledger, a hedge, a picture-less screen answer, a long reply, and a row outside the window.

const w = new AgentWorld();
let roomId = '';
let rid = '';
let usersRid = '';
const T0 = new Date('2026-12-03T06:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

beforeAll(async () => {
  await w.openAgent();
  const room = (await w.rooms()).find((r) => r.rid === w.rid);
  roomId = String(room?.id);
  rid = String(room?.rid);
  const put = (
    thread: string,
    kind: 'message_in' | 'reply' | 'routed',
    when: Date,
    actor: { kind: 'member' | 'session'; key?: string },
    input: Record<string, unknown>,
    output: Record<string, unknown> | null = null,
    tool: string | null = null,
  ) =>
    db.execute(sql`INSERT INTO support_actions
      (room_id, project_id, thread, kind, actor_kind, actor_key, tool, input, output, created_at)
      VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${thread}, ${kind}, ${actor.kind},
        ${actor.key ?? null}, ${tool}, ${JSON.stringify(input)}::jsonb,
        ${output ? JSON.stringify(output) : null}::jsonb, ${when.toISOString()}::timestamptz)`);
  await put('t1', 'message_in', at(0), { kind: 'member', key: 'person-1' }, { text: 'hi' });
  // four replies to person-1 in four minutes
  await put(
    't1',
    'reply',
    at(1),
    { kind: 'session' },
    { text: 'Theo bản ghi em đọc lúc này, bản 0.14.0 đã lên.' },
  ); // i18n-allow: planted ledger phrasing
  await put(
    't1',
    'reply',
    at(2),
    { kind: 'session' },
    { text: 'Em chưa xem được màn hình đó.', shots: ['look-1'] },
    { screen: { claim: 'a button', looks: [] } },
  ); // i18n-allow: planted hedge phrasing
  await put(
    't1',
    'reply',
    at(3),
    { kind: 'session' },
    { text: 'Done.' },
    { screen: { claim: 'a menu', looks: [] } },
  );
  await put('t1', 'reply', at(4), { kind: 'session' }, { text: 'x'.repeat(700) });
  await put('t2', 'message_in', at(10), { kind: 'member', key: 'person-2' }, { text: 'hi' });
  await put('t2', 'reply', at(11), { kind: 'session' }, { text: 'Bản in đã lên.' }); // i18n-allow: planted outcome
  // ISS-1535: a person writes, the agent asks four decisions, posts a correction as a new post 19
  // minutes later (outside the budget), and a master's words land in the same room (planted)
  await put('t3', 'message_in', at(30), { kind: 'member', key: 'person-3' }, { text: 'hi' });
  await put(
    't3',
    'reply',
    at(31),
    { kind: 'session' },
    { text: 'Which day? Which size? Which colour? Which paper?' },
  );
  await put(
    't3',
    'reply',
    at(50),
    { kind: 'session' },
    { text: 'Correction: the paper is fixed.' },
    { correction: 'Correction:' },
  );
  // ISS-1534 (owner 2026-12-04): an escalation told to a person, a decision that carries its
  // recommendation (within the rule), and a long compliant reply (length is no rule)
  await put('t4', 'message_in', at(40), { kind: 'member', key: 'person-4' }, { text: 'hi' });
  await put('t4', 'reply', at(41), { kind: 'session' }, { text: 'I escalated this to the team.' });
  await put('t5', 'message_in', at(42), { kind: 'member', key: 'person-5' }, { text: 'hi' });
  await put(
    't5',
    'reply',
    at(43),
    { kind: 'session' },
    { text: 'Which paper do you want? I recommend **matte**.' },
  );
  await put('t6', 'message_in', at(44), { kind: 'member', key: 'person-6' }, { text: 'hi' });
  await put(
    't6',
    'reply',
    at(45),
    { kind: 'session' },
    { text: `Done. ${'All is in place. '.repeat(60)}` },
  );
  // ISS-1567: a reply naming a box path, a file link and a localhost link (each a place nobody in a
  // room can open) and a reply with an ordinary web link, which is none
  const places: [string, string][] = [
    ['t7', 'The mock-ups are in /home/dev/forge-local-docs/ui-options/a.html now.'],
    ['t8', 'Open file:///home/dev/forge-local-docs/ui-options/a.html to see it.'],
    ['t10', 'It runs at http://localhost:8899/index.html on my side.'],
    ['t11', 'The page is https://example.com/home/news, see the part on prices.'],
  ];
  for (const [i, [thread, text]] of places.entries()) {
    await put(
      thread,
      'message_in',
      at(50 + i * 2),
      { kind: 'member', key: `person-${thread}` },
      { text: 'hi' },
    );
    await put(thread, 'reply', at(51 + i * 2), { kind: 'session' }, { text });
  }
  // a master's post in the owner's room (`rid`) is the team's by design and counts nowhere
  await put(
    't3',
    'routed',
    at(32),
    { kind: 'session' },
    { text: 'status from the master', by: 'u-m' },
    null,
    'master_post',
  );
  // the same post in the group the users read (`rid2`) is the breach
  const users = (await w.rooms()).find((r) => r.rid === w.stand.rid2);
  usersRid = String(users?.rid);
  await db.execute(sql`INSERT INTO support_actions
    (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
    VALUES (${String(users?.id)}::uuid, ${w.projectId}::uuid, 't9', 'routed', 'session', 'master_post',
      ${JSON.stringify({ text: 'status from the master', by: 'u-m' })}::jsonb, ${at(33).toISOString()}::timestamptz)`);
  // ISS-1717: settled records handed into this room's turns are counted per room, in the window only
  for (const [min, record] of [
    [20, 'case-print-sizes'],
    [21, 'precedent-refunds'],
    [24 * 60 * 3, 'case-old'],
  ] as const) {
    await db.execute(sql`INSERT INTO support_actions
      (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
      VALUES (${roomId}::uuid, ${w.projectId}::uuid, '', 'operation', 'core', 'case_reuse',
        ${JSON.stringify({ record, source: 'case' })}::jsonb, ${at(min).toISOString()}::timestamptz)`);
  }
  // outside the window
  await put('t2', 'reply', at(24 * 60 * 3), { kind: 'session' }, { text: 'x'.repeat(900) });
}, 120_000);

afterAll(() => w.stop());

describe('the per-room reply figures are counted in the database (ISS-1534)', () => {
  it('counts length, pictures, screen answers, hedge and ledger replies and the burst, over the window', async () => {
    const rooms = await readRoomReplyMetrics(at(-1), at(60), w.projectId);
    const m = rooms.find((r) => r.room === rid);
    expect(m).toMatchObject({
      replies: 14,
      overLong: 2,
      p90Length: 700,
      images: 1,
      screenAnswers: 2,
      screenAnswersWithImage: 1,
      hedged: 1,
      ledgered: 1,
      maxBurst: 4,
      overBudget: 3,
      correctionPosts: 1,
      askOverLimit: 1,
      askWithoutRecommendation: 1,
      escalationPosts: 1,
      // three replies name a place no one can open; the ordinary web link is no place
      placePosts: 3,
      // the owner's room takes a master's post by design
      coordinationPosts: 0,
    });
  });

  it('counts the settled records handed into the room in the window, and names no rule for them (ISS-1717)', async () => {
    const rooms = await readRoomReplyMetrics(at(-1), at(60), w.projectId);
    expect(rooms.find((r) => r.room === rid)?.reuseHits).toBe(2);
    expect(barBreaches(rooms).map((b) => b.rule)).not.toContain('reuse');
  });

  it('names the room and the rules the planted day breaks, and reads no reply back', async () => {
    const rooms = await readRoomReplyMetrics(at(-1), at(60), w.projectId);
    expect(
      barBreaches(rooms)
        .filter((b) => b.room === rid)
        .map((b) => b.rule),
    ).toEqual([
      'ledger_text',
      'burst',
      'over_budget',
      'correction_post',
      'ask_decisions',
      'ask_recommendation',
      'escalation_post',
      'unreachable_place',
      'post_per_message',
    ]);
    // length is read and never a rule: two replies over 600 characters, and neither is named
    expect(barBreaches(rooms).map((b) => b.rule)).not.toContain('over_long');
    // planted red: a master's post in the group the users read is named by that room and its rule
    const users = barBreaches(rooms).filter((b) => b.room === usersRid);
    expect(users.map((b) => b.rule)).toEqual(['coordination_post']);
    expect(users[0]?.detail).toContain('case door');
    expect(JSON.stringify(rooms)).not.toContain('Done.');
    expect(JSON.stringify(rooms)).not.toContain('0.14.0');
  });

  it('leaves out a window that holds none', async () => {
    expect(await readRoomReplyMetrics(at(-600), at(-500), w.projectId)).toEqual([]);
  });
});
