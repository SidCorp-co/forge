// ISS-1535 c11: roto, marked a bot only in another group of the binding, answers the owner in Forge-Dev's thread jZG7C9PWzH3RpTFRK;
// a desk agent no channel record marks answers in its own thread, known by its chat account's link to a Forge agent account.
// @direct-test-of packages/core/src/support/agent-writers.ts
// @direct-test-of packages/core/src/support/room-day.ts
// @direct-test-of packages/core/src/support/reply-metrics.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { readReplyMetrics } from '../../src/support/reply-metrics.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { createTestProject, createTestUser } from '../helpers/factories.js';

const OWNER = 'owner-chuong';
const AGENT = { key: 'grsL7cSkv2DuR54PE', label: 'roto' };
const PERSON = { key: 'digital-key', label: 'digital' };
const LINKED = { key: 'Hk3desk9AgentLink', label: 'desk-agent' };
const ASKS = 11;
const LINKED_ASKS = 3;

let app: Awaited<typeof import('../../src/index.js')>['app'];
let token: string;
let projectId: string;
let devRoom: string;
const day = { since: new Date('2026-12-31T00:00:00Z'), until: new Date('2027-01-01T00:00:00Z') };

async function seed(): Promise<void> {
  const ownerId = (await createTestUser({ verified: true })).id;
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  token = await signUserToken(ownerId);
  projectId = (await createTestProject(ownerId)).id;
  const [binding] = (await db.execute(sql`
    WITH c AS (
      INSERT INTO integration_connections (owner_type, owner_id, provider, active)
      VALUES ('user', ${ownerId}, 'rocketchat', true) RETURNING id
    )
    INSERT INTO integration_bindings (connection_id, project_id, provider, role, active, config)
    SELECT c.id, ${projectId}::uuid, 'rocketchat', 'service', true,
           jsonb_build_object('provider', 'rocketchat', 'rids', jsonb_build_array('rid-dev', 'rid-communicate'),
                              'support', jsonb_build_object('readers', 'users',
                                'grants', jsonb_build_object('owner', ${OWNER}::text, 'abilities', jsonb_build_array('read_checkout'))))
      FROM c RETURNING id, connection_id`)) as unknown as { id: string; connection_id: string }[];
  const roomAt = async (rid: string) => {
    const principal = (await createTestUser({ kind: 'agent' })).id;
    const [room] = (await db.execute(sql`
      INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, principal_user_id)
      VALUES (${projectId}::uuid, ${binding?.id}::uuid, ${binding?.connection_id}::uuid, ${rid}, ${principal})
      RETURNING id`)) as unknown as { id: string }[];
    return String(room?.id);
  };
  devRoom = await roomAt('rid-dev');
  await roomAt('rid-communicate');
  await db.execute(sql`
    WITH ch AS (
      INSERT INTO support_channels (project_id, rid) VALUES (${projectId}::uuid, 'rid-communicate') RETURNING id
    )
    INSERT INTO support_channel_members (channel_id, username, roles, state)
    SELECT ch.id, m.username, m.roles, 'inferred' FROM ch,
      (VALUES (${AGENT.label}, ARRAY['bot', 'technical']::text[]), (${PERSON.label}, ARRAY['technical']::text[])) AS m(username, roles)`);
  await db.execute(
    sql`INSERT INTO support_channels (project_id, rid) VALUES (${projectId}::uuid, 'rid-dev')`,
  );
  const deskAgent = (await createTestUser({ kind: 'agent' })).id;
  await db.execute(sql`
    INSERT INTO assistant_speaker_links (source, external_namespace, external_id, external_label, user_id, confirmed_via)
    VALUES ('rocketchat', 'chat.example', ${LINKED.key}, ${LINKED.label}, ${deskAgent}::uuid, 'channel_email_match')`);
}

async function said(
  thread: string,
  who: { key: string; label: string },
  at: Date,
  text: string,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, external_id, delivered_at, created_at)
    VALUES (${devRoom}::uuid, ${projectId}::uuid, ${thread}, 'message_in', 'member', ${who.key}, ${who.label},
            jsonb_build_object('text', ${text}::text), ${randomUUID()}, ${sqlTimestamp(at)}, ${sqlTimestamp(at)})`);
}

async function dayOf(): Promise<{
  replies: number;
  ownerWaiting: { thread: string; minutes: number }[];
}> {
  const q = `since=${encodeURIComponent(day.since.toISOString())}&until=${encodeURIComponent(day.until.toISOString())}`;
  const res = await app.request(`/api/projects/${projectId}/support/rooms/${devRoom}/day?${q}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = (await res.json()) as Awaited<ReturnType<typeof dayOf>>;
  expect(res.status, JSON.stringify(body)).toBe(200);
  return body;
}

beforeAll(async () => {
  testEnv();
  ({ app } = await import('../../src/index.js'));
  await seed();
  for (let i = 0; i < ASKS; i++) {
    const at = new Date(Date.UTC(2026, 11, 31, 13, 2 + 3 * i, 22));
    await said('jZG7C9PWzH3RpTFRK', { key: OWNER, label: 'chuongld' }, at, `Ask ${i}`);
    await said('jZG7C9PWzH3RpTFRK', AGENT, new Date(at.getTime() + 20_000), `**roto: answer ${i}`);
  }
  for (let i = 0; i < LINKED_ASKS; i++) {
    const at = new Date(Date.UTC(2026, 11, 31, 16, 5 * i, 0));
    await said('desk-thread', { key: OWNER, label: 'chuongld' }, at, `Desk ask ${i}`);
    await said('desk-thread', LINKED, new Date(at.getTime() + 15_000), `desk answer ${i}`);
  }
  const asked = new Date('2026-12-31T15:00:00Z');
  await said('person-thread', { key: OWNER, label: 'chuongld' }, asked, 'Who is on call?');
  await said('person-thread', PERSON, new Date(asked.getTime() + 20_000), 'I am.');
}, 120_000);

afterAll(closeWorld);

describe("an agent on a member account answers in the room's day and the daily metrics (ISS-1535 c11)", () => {
  it('reads none of the eleven asks roto answered as the owner waiting, and counts its answers as replies', async () => {
    const read = await dayOf();
    expect(read.ownerWaiting.filter((w) => w.thread === 'jZG7C9PWzH3RpTFRK')).toEqual([]);
    expect(read.replies).toBe(ASKS + LINKED_ASKS);
  });

  it('reads an agent known only by its link to a Forge agent account as answering', async () => {
    const read = await dayOf();
    expect(read.ownerWaiting.filter((w) => w.thread === 'desk-thread')).toEqual([]);
  });

  it("keeps the owner waiting where only another person answered, and counts no person's message as a reply", async () => {
    const read = await dayOf();
    expect(read.ownerWaiting.map((w) => w.thread)).toEqual(['person-thread']);
    const metrics = await readReplyMetrics(projectId, day.since, day.until);
    // before c11: 0 replies to 24 messages, roto's answers read as messages members wrote
    expect({ replies: metrics.replies, messages: metrics.messages }).toEqual({
      replies: ASKS + LINKED_ASKS,
      messages: ASKS + LINKED_ASKS + 2,
    });
  });
});
