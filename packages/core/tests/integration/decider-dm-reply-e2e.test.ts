/**
 * @direct-test-of packages/core/src/support/decider-dm-reply.ts
 * @direct-test-of packages/core/src/questions/decider-dm.ts
 * @direct-test-of packages/core/src/integrations/rocketchat/connection-manager.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { addProjectMember, createTestProject, createTestUser, rows } from '../helpers/factories.js';

vi.mock('../../src/support/thread.js', async (orig) => ({
  ...(await orig<typeof import('../../src/support/thread.js')>()),
  roomAuth: async () => ({ auth: {}, namespace: 'chat.test' }),
}));
vi.mock('../../src/support/dispatch.js', async (orig) => ({
  ...(await orig<typeof import('../../src/support/dispatch.js')>()),
  deliverWaiting: async () => undefined,
}));

const DECIDER_CHAT = 'chat-u-decider';
let projectId: string;
let roomId: string;
let decider: string;
let connectionId: string;

const plantQuestion = async (dmRid: string | null, status = 'open') => {
  const id = randomUUID();
  await rows(sql`INSERT INTO agent_questions (id, project_id, status, asked_of_user_id, blocker_kind, steps, decider_dm_rid)
    VALUES (${id}, ${projectId}, ${status}, ${decider}, 'human', '[]'::jsonb, ${dmRid})`);
  await rows(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input, external_id)
    VALUES (${roomId}, ${projectId}, ${`question-${id}-1`}, 'message_in', 'core',
      ${JSON.stringify({ note: 'task', forgeQuestion: id, round: 1 })}::jsonb, ${`question-${id}-1`})`);
  return id;
};

const dm = (rid: string, userId: string, text = 'Yes, keep the draft rows.') => ({
  id: `msg-${randomUUID()}`,
  rid,
  text,
  userId,
  username: 'tung',
  isSystem: false,
  isEdited: false,
  images: [],
  mentions: [],
});

const recorded = (messageId: string) =>
  rows<{ thread: string; actor_key: string; input: { text: string } }>(
    sql`SELECT thread, actor_key, input FROM support_actions WHERE room_id = ${roomId} AND external_id = ${messageId}`,
  );

beforeAll(async () => {
  const owner = await createTestUser({ verified: true });
  decider = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(owner.id)).id;
  await addProjectMember(projectId, decider, 'member');
  connectionId = randomUUID();
  await rows(sql`INSERT INTO integration_connections (id, owner_type, owner_id, provider, config)
    VALUES (${connectionId}, 'user', ${owner.id}, 'rocketchat', '{"serverUrl":"https://chat.example.test"}'::jsonb)`);
  const [binding] = await rows<{ id: string }>(sql`INSERT INTO integration_bindings
    (project_id, connection_id, provider, role, config, label)
    VALUES (${projectId}, ${connectionId}, 'rocketchat', 'service', '{"rids":["AGENT1"]}'::jsonb, 'room') RETURNING id`);
  const [room] = await rows<{ id: string }>(sql`INSERT INTO support_rooms
    (project_id, binding_id, connection_id, rid, kind, principal_user_id)
    VALUES (${projectId}, ${binding?.id}, ${connectionId}, 'AGENT1', 'support', ${owner.id}) RETURNING id`);
  roomId = String(room?.id);
  await rows(sql`INSERT INTO assistant_speaker_links
    (source, external_namespace, external_id, external_label, user_id, confirmed_via)
    VALUES ('rocketchat', 'chat.test', ${DECIDER_CHAT}, 'tung', ${decider}, 'channel_email_match')`);
}, 120_000);

describe('a decider’s direct reply to an open product question (ISS-2027: no room is handed it)', () => {
  it('is taken by no room: nothing is recorded, from the decider or anyone, for an open question or a closed one', async () => {
    const { takeDeciderDmReply } = await import('../../src/support/decider-dm-reply.js');
    await plantQuestion('dm-A');
    await plantQuestion('dm-C', 'answered');
    const cases = [
      dm('dm-A', DECIDER_CHAT),
      dm('dm-A', 'chat-u-someone-else'),
      dm('dm-C', DECIDER_CHAT),
    ];
    for (const m of cases) {
      expect(await takeDeciderDmReply(m)).toBe(false);
      expect(await recorded(m.id)).toEqual([]);
    }
  });
});

describe('the receiver offers an unbound direct message to the decider path first', () => {
  const routed = async (m: ReturnType<typeof dm>) => {
    const { rocketChatManager } = await import(
      '../../src/integrations/rocketchat/connection-manager.js'
    );
    const { provideDeciderDmReply } = await import(
      '../../src/integrations/rocketchat/room-handlers.js'
    );
    const { takeDeciderDmReply } = await import('../../src/support/decider-dm-reply.js');
    provideDeciderDmReply(takeDeciderDmReply);
    const held = rocketChatManager as unknown as {
      conns: Map<string, unknown>;
      route(id: string, m: unknown): Promise<void>;
    };
    held.conns.set(connectionId, { botUserId: 'bot', routes: new Map() });
    try {
      await held.route(connectionId, m);
    } finally {
      held.conns.delete(connectionId);
    }
  };

  it('leaves the decider’s direct message, as any other, unrecorded', async () => {
    await plantQuestion('dm-D');
    const reply = dm('dm-D', DECIDER_CHAT, 'Go with no.');
    await routed(reply);
    expect(await recorded(reply.id)).toEqual([]);
  });
});
