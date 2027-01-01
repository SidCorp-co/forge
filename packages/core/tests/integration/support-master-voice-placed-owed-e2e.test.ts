import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { roomById } from '../../src/support/store.js';
import { roomAuth } from '../../src/support/thread.js';
import { rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { voicedSibling } from '../helpers/support-reach.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-person.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/thread-answer.ts
// @direct-test-of packages/core/src/support/health.ts
// ISS-2193: delivery follows the receiver's placement: owed where it placed the message, answered only by a later master post.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let roomId = '';
const MIN = 60_000;
const T0 = Date.now() - 60 * MIN;
const at = (min: number) => new Date(T0 + min * MIN);
const THREAD = '2LXqedA3ctDszKwHY';
const OWNER = 'u-owner';
const EPOD = '00000000-0000-4000-8000-0000000000e1';
let seq = 0;

async function seedPlaced(o: { text: string; created: Date; handed: Date; projects: string[] }) {
  const [r] = await rows<{ id: string }>(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${THREAD}, 'message_in', 'member', ${OWNER}, 'owner',
                ${JSON.stringify({ text: o.text, addressed: 'others', replyTo: 'relayed-1' })}::jsonb,
                ${JSON.stringify({ voiced: { projects: o.projects, basis: 'placed' }, receiver: { state: 'placed', attempt: 1, at: o.handed.toISOString() } })}::jsonb,
                ${`ext-${++seq}`}, ${sqlTimestamp(o.created)}, ${sqlTimestamp(o.created)})
        RETURNING id`,
  );
  return String(r?.id);
}

const masterPost = (when: Date, answers: string[], project?: string) =>
  db.execute(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${THREAD}, 'routed', 'session', 'master_post', ${JSON.stringify({ text: 'answered', answers, ...(project ? { for: project } : {}) })}::jsonb, ${sqlTimestamp(when)})`,
  );
const clear = () => db.execute(sql`DELETE FROM support_actions WHERE room_id = ${roomId}::uuid`);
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
  await voicedSibling(w, roomId, { id: EPOD });
  const { namespace } = await roomAuth((await roomById(roomId)) as never);
  await db.execute(
    sql`INSERT INTO assistant_speaker_links (source, external_namespace, external_id, user_id, confirmed_via)
        VALUES ('rocketchat', ${namespace}, ${OWNER}, ${w.ownerId}::uuid, 'chat_code')`,
  );
}, 120_000);

afterAll(async () => {
  await db.execute(sql`DELETE FROM assistant_speaker_links WHERE external_id = ${OWNER}`);
  await w.stop();
});

describe('ISS-2193: the owed read follows the receiver’s placement', () => {
  it('lists a placed owner message (team seat, addressed others, a reply) though a master post answered an earlier-handed message', async () => {
    await clear();
    const earlier = await seedPlaced({
      text: 'earlier',
      created: at(0),
      handed: at(1),
      projects: [w.projectId],
    });
    await seedPlaced({ text: 'later', created: at(10), handed: at(30), projects: [w.projectId] });
    await masterPost(at(20), [earlier]); // answers `earlier`; `later` was handed only at 30
    expect(await owedTo(w.projectId)).toEqual(['later']);
  });

  it('lists a message placed on another project to that project only', async () => {
    await clear();
    await seedPlaced({ text: 'about epod', created: at(10), handed: at(11), projects: [EPOD] });
    expect(await owedTo(w.projectId)).toEqual([]);
    expect(await owedTo(EPOD)).toEqual(['about epod']);
  });

  it('does not list a message once a post was made after it was handed on', async () => {
    await clear();
    const answered = await seedPlaced({
      text: 'answered',
      created: at(10),
      handed: at(11),
      projects: [w.projectId],
    });
    await masterPost(at(20), [answered]);
    expect(await owedTo(w.projectId)).toEqual([]);
  });
});

describe('ISS-2207 c6: a replayed message keeps its own age, and a bot answer the replay found settles it', () => {
  const DAY = 24 * 60 * MIN;
  const backfillAnswer = (when: Date) =>
    db.execute(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
          VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${THREAD}, 'routed', 'core', 'answered_elsewhere', ${JSON.stringify({ backfill: true, post: 'b1' })}::jsonb, ${sqlTimestamp(when)})`,
    );
  it('does not list a two-day-old message the bot answered later in its thread, and lists the unanswered one', async () => {
    await clear();
    const old = new Date(Date.now() - 2 * DAY);
    await seedPlaced({
      text: 'answered long ago',
      created: old,
      handed: old,
      projects: [w.projectId],
    });
    await backfillAnswer(new Date(old.getTime() + 5 * MIN));
    await seedPlaced({
      text: 'other thread still waiting',
      created: new Date(Date.now() - DAY),
      handed: new Date(Date.now() - DAY),
      projects: [w.projectId],
    });
    expect(await owedTo(w.projectId)).toEqual(['other thread still waiting']);
  });
  it('does not list a five-day-old message: it is stamped with its own time, past the three days a wait lasts', async () => {
    await clear();
    const old = new Date(Date.now() - 5 * DAY);
    await seedPlaced({ text: 'five days', created: old, handed: old, projects: [w.projectId] });
    expect(await owedTo(w.projectId)).toEqual([]);
  });
});

describe('ISS-2193: a message waiting on its master past ten minutes is on the room’s health', () => {
  type Health = { causes: { code: string }[] };
  const causes = async () =>
    ((await w.rooms())[0]?.health as (Health & { causes: { detail: string }[] }) | undefined)
      ?.causes ?? [];
  const codes = async () => (await causes()).map((c) => c.code);
  const waitLine = async () => (await causes()).find((c) => c.code === 'MASTER_WAIT')?.detail;

  it('reads MASTER_WAIT while an old placed message is unanswered, and not once a post answers it', async () => {
    await clear();
    const waiting = await seedPlaced({
      text: 'waiting',
      created: at(10),
      handed: at(11),
      projects: [w.projectId],
    });
    expect(await codes()).toContain('MASTER_WAIT');
    await masterPost(at(20), [waiting]);
    expect(await codes()).not.toContain('MASTER_WAIT');
  });

  // ISS-2288 c178 (FB-1834): red before, the line said 1 message waits and "the master's owed list holds them", naming no project
  it('in a room two projects share, names the project a message is owed to, by the rule of its owed list, and only that one', async () => {
    await clear();
    const [epod] = await rows<{ name: string }>(
      sql`SELECT name FROM projects WHERE id = ${EPOD}::uuid`,
    );
    const [home] = await rows<{ name: string }>(
      sql`SELECT name FROM projects WHERE id = ${w.projectId}::uuid`,
    );
    const waiting = await seedPlaced({
      text: 'about epod',
      created: at(10),
      handed: at(11),
      projects: [EPOD],
    });
    expect(await owedTo(w.projectId)).toEqual([]);
    expect(await owedTo(EPOD)).toEqual(['about epod']);
    const line = await waitLine();
    expect(line).toContain(`1 owed to ${String(epod?.name)} (the oldest 50 min)`);
    expect(line).not.toContain(String(home?.name));
    await masterPost(at(20), [waiting], EPOD);
    expect(await waitLine()).toBeUndefined();
  });

  it('reads no wait for a message the owed lists leave out: a member message voiced on no project', async () => {
    await clear();
    await seedPlaced({ text: 'placed on none', created: at(10), handed: at(11), projects: [] });
    expect(await waitLine()).toBeUndefined();
  });
});
