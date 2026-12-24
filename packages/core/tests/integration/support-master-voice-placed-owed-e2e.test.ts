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
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-person.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/thread-answer.ts
// @direct-test-of packages/core/src/support/health.ts
//
// ISS-2193: an owner's messages in Orvio's master-voiced thread were placed by the receiver but never listed as
// owed to Orvio's master. The receiver's placement rewrote the block to basis `placed`, the owner's seat on the
// project read as the team reporting, and a master post made before the master was handed a message answered it.
// Delivery follows the receiver's placement: owed where it placed the message, answered only by a post made after
// the message was handed on.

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

/** An owner message the receiver placed on `projects`, handed on at `handed`. */
async function seedPlaced(o: { text: string; created: Date; handed: Date; projects: string[] }) {
  await rows(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${THREAD}, 'message_in', 'member', ${OWNER}, 'owner',
                ${JSON.stringify({ text: o.text, addressed: 'others', replyTo: 'relayed-1' })}::jsonb,
                ${JSON.stringify({ voiced: { projects: o.projects, basis: 'placed' }, receiver: { state: 'placed', attempt: 1, at: o.handed.toISOString() } })}::jsonb,
                ${`ext-${++seq}`}, ${sqlTimestamp(o.created)}, ${sqlTimestamp(o.created)})
        RETURNING id`,
  );
}

const masterPost = (when: Date) =>
  db.execute(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
        VALUES (${roomId}::uuid, ${w.projectId}::uuid, ${THREAD}, 'routed', 'session', 'master_post', '{"text":"answered"}'::jsonb, ${sqlTimestamp(when)})`,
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
  // the owner holds a seat on the project: his chat account is linked to it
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
    await seedPlaced({ text: 'earlier', created: at(0), handed: at(1), projects: [w.projectId] });
    await seedPlaced({ text: 'later', created: at(10), handed: at(30), projects: [w.projectId] });
    await masterPost(at(20)); // answers `earlier`; `later` was handed only at 30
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
    await seedPlaced({
      text: 'answered',
      created: at(10),
      handed: at(11),
      projects: [w.projectId],
    });
    await masterPost(at(20));
    expect(await owedTo(w.projectId)).toEqual([]);
  });
});

describe('ISS-2193: a message waiting on its master past ten minutes is on the room’s health', () => {
  type Health = { causes: { code: string }[] };
  const codes = async () =>
    ((await w.rooms())[0]?.health as Health | undefined)?.causes.map((c) => c.code) ?? [];

  it('reads MASTER_WAIT while an old placed message is unanswered, and not once a post answers it', async () => {
    await clear();
    await seedPlaced({ text: 'waiting', created: at(10), handed: at(11), projects: [w.projectId] });
    expect(await codes()).toContain('MASTER_WAIT');
    await masterPost(at(20));
    expect(await codes()).not.toContain('MASTER_WAIT');
  });
});
