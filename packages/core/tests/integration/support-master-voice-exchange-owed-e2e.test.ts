import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { carryRoomBacklogToMasters } from '../../src/support/master-voice-backlog.js';
import { roomMessagesOwed, roomMessagesOwedOn } from '../../src/support/master-voice-owed.js';
import { roomById } from '../../src/support/store.js';
import { createTestProject, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-person.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/thread-answer.ts
// @direct-test-of packages/core/src/support/health.ts
// ISS-2207: a message the receiver placed as an exchange between people (only on facts or closed points) is owed to no master; a wait is; a carried backlog row retracted is hidden.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let roomId = '';
const MIN = 60_000;
const T0 = Date.now() - 60 * MIN;
const at = (min: number) => new Date(T0 + min * MIN);
const THREAD = '2LXqedA3ctDszKwHY';
const OWNER = 'u-owner';
let EPOD = '';
let seq = 0;

let conversation = '';
let EPOD2 = '';

async function seedConversation() {
  const [c] = await rows<{ id: string }>(
    sql`INSERT INTO conversations (adapter, external_id, shape) VALUES ('rocketchat', ${`iss2207-${Date.now()}`}, 'group') RETURNING id`,
  );
  conversation = String(c?.id);
}

/** A placed message whose points are `kinds` (kind:state), the way the receiver's `place` leaves them. */
async function seedPlaced(o: {
  text: string;
  created: Date;
  projects: string[];
  points: string[];
  author?: string;
  voiced?: Record<string, unknown> | null;
  thread?: string;
}) {
  const n = ++seq;
  const [m] = await rows<{ id: string }>(
    sql`INSERT INTO conversation_messages (conversation_id, seq, role, content, external_id, author_key)
        VALUES (${conversation}::uuid, ${n}, 'user', ${o.text}, ${`ext-${n}`}, ${o.author ?? OWNER}) RETURNING id`,
  );
  let ord = 0;
  for (const p of o.points) {
    const [kind, state] = p.split(':') as [string, string];
    for (const project of o.projects.length > 0 ? o.projects : [null]) {
      const [node] = await rows<{ id: string }>(
        sql`INSERT INTO conversation_nodes (conversation_id, kind, state, statement, visibility, born_message_id, project_id)
            VALUES (${conversation}::uuid, ${kind}, ${state}, ${o.text}, 'group', ${m?.id}::uuid, ${project}::uuid) RETURNING id`,
      );
      await db.execute(
        sql`INSERT INTO conversation_placements (conversation_id, message_id, revision, ord, act, node_id, fingerprint)
            VALUES (${conversation}::uuid, ${m?.id}::uuid, 1, ${ord}, 'open', ${node?.id}::uuid, 'x')`,
      );
      ord += 1;
    }
  }
  const voiced = o.voiced === undefined ? { projects: o.projects, basis: 'placed' } : o.voiced;
  await db.execute(
    sql`INSERT INTO support_actions (room_id, project_id, conversation_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${conversation}::uuid, ${o.thread ?? THREAD}, 'message_in', 'member', ${o.author ?? OWNER}, 'someone',
                ${JSON.stringify({ text: o.text })}::jsonb,
                ${JSON.stringify({ ...(voiced ? { voiced } : {}), receiver: { state: 'placed', attempt: 1, at: new Date(o.created.getTime() + MIN).toISOString() } })}::jsonb,
                ${`ext-${n}`}, ${sqlTimestamp(o.created)}, ${sqlTimestamp(o.created)})`,
  );
  const [row] = await rows<{ id: string }>(
    sql`SELECT id FROM support_actions WHERE room_id = ${roomId}::uuid AND external_id = ${`ext-${n}`}`,
  );
  return String(row?.id);
}

const masterPost = (
  when: Date,
  o: { answers?: string[]; forProject?: string; thread?: string } = {},
) =>
  db.execute(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${o.thread ?? THREAD}, 'routed', 'session', 'master_post',
                ${JSON.stringify({ text: 'answered', ...(o.answers ? { answers: o.answers } : {}), ...(o.forProject ? { for: o.forProject } : {}) })}::jsonb,
                ${sqlTimestamp(when)})`,
  );

const clear = async () => {
  await db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
  await db.execute(sql`DELETE FROM conversations WHERE id = ${conversation}::uuid`);
  await seedConversation();
};
const owedTo = async (project: string) => (await roomMessagesOwed(project)).map((m) => m.text);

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
  EPOD = (await createTestProject(w.ownerId, { name: 'Epod Test' })).id;
  EPOD2 = (await createTestProject(w.ownerId, { name: 'Other Test' })).id;
  await seedConversation();
}, 120_000);

afterAll(async () => {
  await db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
  await w.stop();
});

describe('ISS-2207: an exchange between people the receiver placed is owed to no master', () => {
  it('lists an owner message placed as an open wait, and not a team message placed only as a fact or on a closed point', async () => {
    await clear();
    await seedPlaced({
      text: 'owner asks',
      created: at(10),
      projects: [w.projectId],
      points: ['wait:open'],
    });
    await seedPlaced({
      text: 'roto to lucy',
      created: at(11),
      projects: [w.projectId],
      points: ['fact:open'],
      author: 'u-roto',
    });
    await seedPlaced({
      text: 'thanks lucy',
      created: at(12),
      projects: [w.projectId],
      points: ['question:closed'],
      author: 'u-sal',
    });
    await seedPlaced({
      text: 'dropped aside',
      created: at(13),
      projects: [w.projectId],
      points: ['wait:dropped'],
      author: 'u-sal',
    });
    expect(await owedTo(w.projectId)).toEqual(['owner asks']);
  });

  it('a message placed on a fact and on an open question is a wait; a wait closed later stops being owed', async () => {
    await clear();
    await seedPlaced({
      text: 'mixed',
      created: at(10),
      projects: [w.projectId],
      points: ['fact:open', 'question:open'],
    });
    expect(await owedTo(w.projectId)).toEqual(['mixed']);
    await db.execute(
      sql`UPDATE conversation_nodes SET state = 'closed' WHERE conversation_id = ${conversation}::uuid`,
    );
    expect(await owedTo(w.projectId)).toEqual([]);
  });

  it('raises MASTER_WAIT for a wait and none for the same message placed as an exchange', async () => {
    type Health = { causes: { code: string }[] };
    const codes = async () =>
      ((await w.rooms())[0]?.health as Health | undefined)?.causes.map((c) => c.code) ?? [];
    await clear();
    await seedPlaced({
      text: 'team talk',
      created: at(10),
      projects: [w.projectId],
      points: ['fact:open'],
      author: 'u-roto',
    });
    expect(await codes()).not.toContain('MASTER_WAIT');
    await seedPlaced({
      text: 'owner asks',
      created: at(11),
      projects: [w.projectId],
      points: ['wait:open'],
    });
    expect(await codes()).toContain('MASTER_WAIT');
  });

  it('counts a message placed on two projects once in the room read, and lists it to each project', async () => {
    await clear();
    await seedPlaced({
      text: 'both',
      created: at(10),
      projects: [w.projectId, EPOD],
      points: ['wait:open'],
    });
    expect((await roomMessagesOwedOn(roomId)).map((m) => m.text)).toEqual(['both']);
    expect(await owedTo(w.projectId)).toEqual(['both']);
    expect(await owedTo(EPOD)).toEqual(['both']);
    expect(await owedTo(EPOD2)).toEqual([]);
  });
});

describe('ISS-2207: the backlog sweep carries only what the receiver placed as a wait', () => {
  it('carries a wait and leaves an exchange uncarried', async () => {
    await clear();
    const now = new Date();
    const recent = (min: number) => new Date(now.getTime() - min * MIN);
    await seedPlaced({
      text: 'ask',
      created: recent(30),
      projects: [w.projectId],
      points: ['wait:open'],
      voiced: null,
    });
    await seedPlaced({
      text: 'chat',
      created: recent(29),
      projects: [w.projectId],
      points: ['fact:open'],
      voiced: null,
      author: 'u-roto',
    });
    const room = (await roomById(roomId)) as NonNullable<Awaited<ReturnType<typeof roomById>>>;
    await carryRoomBacklogToMasters(room, now);
    const carried = await rows<{ text: string }>(
      sql`SELECT input->>'text' AS text FROM support_actions WHERE room_id = ${roomId}::uuid AND output ? 'voiced'`,
    );
    expect(carried.map((c) => c.text)).toEqual(['ask']);
  });
});

describe('ISS-2207: a carried backlog row is retracted, not deleted', () => {
  it('hides a row carrying voiced.retracted and keeps the row', async () => {
    await clear();
    await seedPlaced({
      text: 'carried in error',
      created: at(10),
      projects: [w.projectId],
      points: ['wait:open'],
      voiced: { projects: [w.projectId], basis: 'placed', backlog: true },
    });
    expect(await owedTo(w.projectId)).toEqual(['carried in error']);
    await db.execute(
      sql`UPDATE support_actions SET output = jsonb_set(output, '{voiced,retracted}', '{"issue":"ISS-2207","at":"2026-12-24T13:08:00Z"}'::jsonb) WHERE room_id = ${roomId}::uuid AND output->'voiced'->>'backlog' = 'true'`,
    );
    expect(await owedTo(w.projectId)).toEqual([]);
    const [kept] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM support_actions WHERE room_id = ${roomId}::uuid`,
    );
    expect(kept?.n).toBe(1);
  });
});

describe('ISS-2207: a master post answers only the message it names, and only by the project it was owed to', () => {
  it('a later post answering B settles no older message A of the thread (red before: any later post settled all)', async () => {
    await clear();
    const a = await seedPlaced({
      text: 'A older',
      created: at(10),
      projects: [w.projectId],
      points: ['wait:open'],
    });
    const b = await seedPlaced({
      text: 'B newer',
      created: at(12),
      projects: [w.projectId],
      points: ['wait:open'],
    });
    await masterPost(at(20), { answers: [b] });
    expect(await owedTo(w.projectId)).toEqual(['A older']);
    await masterPost(at(25), { answers: [a] });
    expect(await owedTo(w.projectId)).toEqual([]);
  });

  it('a post naming no message settles none, whichever project or thread it stands in (decision 2026-12-24, judge 14)', async () => {
    await clear();
    await seedPlaced({
      text: 'A',
      created: at(10),
      projects: [w.projectId],
      points: ['wait:open'],
    });
    await seedPlaced({
      text: 'other thread',
      created: at(11),
      projects: [w.projectId],
      points: ['wait:open'],
      thread: 'otherThread',
    });
    await seedPlaced({
      text: 'for epod',
      created: at(12),
      projects: [EPOD],
      points: ['wait:open'],
    });
    await seedPlaced({
      text: 'later',
      created: at(30),
      projects: [w.projectId],
      points: ['wait:open'],
    });
    await masterPost(at(20));
    expect(await owedTo(w.projectId)).toEqual(['A', 'other thread', 'later']);
    expect(await owedTo(EPOD)).toEqual(['for epod']);
  });

  it('another project’s master post settles nothing, even naming the message (red before)', async () => {
    await clear();
    const a = await seedPlaced({
      text: 'A',
      created: at(10),
      projects: [w.projectId],
      points: ['wait:open'],
    });
    await masterPost(at(20), { answers: [a], forProject: EPOD });
    expect(await owedTo(w.projectId)).toEqual(['A']);
  });

  it('owes an “ok” and a bold dated opening the receiver placed as waits: no text rule drops them', async () => {
    await clear();
    await seedPlaced({
      text: 'ok',
      created: at(10),
      projects: [w.projectId],
      points: ['wait:open'],
    });
    await seedPlaced({
      text: '**Báo cáo 24/12** please check',
      created: at(11),
      projects: [w.projectId],
      points: ['wait:open'],
    });
    expect(await owedTo(w.projectId)).toEqual(['ok', '**Báo cáo 24/12** please check']);
  });
});

describe('ISS-2193 c1/c7: an owner message stays owed until a post names it, whatever the master posted in its thread (message 3c497009)', () => {
  it('a plain same-thread post by the master that names nothing leaves the owner message owed; naming it settles it', async () => {
    await clear();
    await seedPlaced({
      text: 'owner asks',
      created: at(10),
      projects: [w.projectId],
      points: ['wait:open'],
    });
    expect(await owedTo(w.projectId)).toEqual(['owner asks']);
    await masterPost(at(15));
    expect(await owedTo(w.projectId)).toEqual(['owner asks']);
    const [owner] = await roomMessagesOwed(w.projectId);
    await masterPost(at(16), { answers: [String(owner?.id)] });
    expect(await owedTo(w.projectId)).toEqual([]);
  });
});

describe('ISS-2207: a message placed on two projects that one master answered reads as answered, by whom, to the other', () => {
  it('shows the other master the answer, owed to no one, and counts it no wait', async () => {
    await clear();
    const both = await seedPlaced({
      text: 'both',
      created: at(10),
      projects: [w.projectId, EPOD],
      points: ['wait:open'],
    });
    await masterPost(at(20), { answers: [both] });
    // the answering project's own read is clear
    expect(await owedTo(w.projectId)).toEqual([]);
    // the other project's read keeps it, marked answered, naming who and when
    const read = await roomMessagesOwed(EPOD, new Date(T0 + 70 * MIN));
    expect(read.map((m) => m.text)).toEqual(['both']);
    expect(read[0]?.answeredBy?.at).toBe(at(20).toISOString());
    expect(read[0]?.answeredBy?.project).toBeTruthy();
    expect(await roomMessagesOwedOn(roomId)).toEqual([]);
  });
});

describe('ISS-2207: the boot sweep carries only what is genuinely owed (the 460 case)', () => {
  it('carries the few unanswered, placed-here messages out of ~450 a master already posted after', async () => {
    await clear();
    const now = new Date();
    const ago = (min: number) => new Date(now.getTime() - min * MIN);
    const placed = { points: ['wait:open'] };
    // 450 messages placed on this project, all followed by a master post of this project in their thread
    const byThread = new Map<string, string[]>();
    for (let i = 0; i < 450; i += 1) {
      const id = await seedPlaced({
        text: `old ${i}`,
        created: ago(900 - i),
        projects: [w.projectId],
        ...placed,
        voiced: null,
        thread: `T${i % 30}`,
      });
      byThread.set(`T${i % 30}`, [...(byThread.get(`T${i % 30}`) ?? []), id]);
    }
    for (let t = 0; t < 30; t += 1)
      await db.execute(
        sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
            VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${`T${t}`}, 'routed', 'session', 'master_post', ${JSON.stringify({ text: 'done', answers: byThread.get(`T${t}`) })}::jsonb, ${sqlTimestamp(ago(60))})`,
      );
    // the genuinely owed: unanswered, placed on this project, in a thread no master posted in
    for (const text of ['owed 1', 'owed 2'])
      await seedPlaced({
        text,
        created: ago(30),
        projects: [w.projectId],
        ...placed,
        voiced: null,
        thread: 'fresh',
      });
    // placed on another project: owed to that one, not carried to this record's master
    await seedPlaced({
      text: 'epod only',
      created: ago(29),
      projects: [EPOD],
      ...placed,
      voiced: null,
      thread: 'fresh',
    });
    // placed on no project: the sweep cannot decide by the facts and carries nothing
    await seedPlaced({
      text: 'no project',
      created: ago(28),
      projects: [],
      ...placed,
      voiced: null,
      thread: 'fresh',
    });
    const room = (await roomById(roomId)) as NonNullable<Awaited<ReturnType<typeof roomById>>>;
    await carryRoomBacklogToMasters(room, now);
    const carried = await rows<{ text: string }>(
      sql`SELECT input->>'text' AS text FROM support_actions WHERE room_id = ${roomId}::uuid AND output ? 'voiced' ORDER BY created_at`,
    );
    // the carry writes both rows in one millisecond, so their created_at ties: which, not in what order
    expect(carried.map((c) => c.text).sort()).toEqual(['owed 1', 'owed 2']);
    expect(await owedTo(w.projectId)).toEqual(['owed 1', 'owed 2']);
  });
});
