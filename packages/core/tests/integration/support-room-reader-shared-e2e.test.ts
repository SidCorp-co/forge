import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { openConversation } from '../../src/conversations/index.js';
import { threadConversation } from '../../src/support/thread-conversation.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { addProjectMember, createTestProject, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/read.ts
// @direct-test-of packages/core/src/support/actions-route.ts
// @direct-test-of packages/core/src/support/thread-conversation.ts

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let sibling = '';
let siblingTok = '';

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Babo',
    config: {
      serverUrl: chat.serverUrl,
      role: {
        name: 'babo',
        persona: 'You are Babo. You coordinate Forge and delivery for the team.',
        grants: ['read'],
      },
    },
    secrets: { authToken: chat.bot.authToken, userId: chat.bot.userId },
    bindings: [
      {
        projectId: w.projectId,
        role: 'service',
        target: { provider: 'rocketchat', rids: [chat.rid], operations: { scope: 'forge' } },
      },
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  await settleOutbox();
  const [org] = await rows<{ org_id: string; created_by: string }>(
    sql`SELECT org_id, created_by FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  sibling = (await createTestProject(String(org?.created_by), { orgId: String(org?.org_id) })).id;
  await addProjectMember(sibling, String(org?.created_by), 'owner');
  siblingTok = w.owner;
}, 120_000);

afterAll(() => w.stop());

describe('the room list and the room reader agree (D6)', () => {
  it('opens, for the sibling project, a shared room its list shows, and still refuses a room no list shows', async () => {
    const list = await api(siblingTok, 'GET', `/api/projects/${sibling}/support/rooms`);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const listed = (list.body.rooms ?? list.body) as { id: string }[];
    const shared = listed.find((r) => r.id);
    expect(shared, JSON.stringify(list.body)).toBeTruthy();
    const read = await api(
      siblingTok,
      'GET',
      `/api/projects/${sibling}/support/rooms/${shared?.id}/actions`,
    );
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const day = await api(
      siblingTok,
      'GET',
      `/api/projects/${sibling}/support/rooms/${shared?.id}/day`,
    );
    expect(day.status, JSON.stringify(day.body)).toBe(200);
    const none = await api(
      siblingTok,
      'GET',
      `/api/projects/${sibling}/support/rooms/00000000-0000-4000-8000-000000000000/actions`,
    );
    expect(none.status).toBe(404);
  });
});

describe('a thread reads its own conversation (D7)', () => {
  it('is not the top conversation an older core note of the thread was recorded in', async () => {
    const thread = 'thread-d7';
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE project_id = ${w.projectId}::uuid LIMIT 1`,
    );
    const own = await openConversation({
      adapter: 'rocketchat',
      externalId: `srv ${chat.rid} ${thread}`,
      shape: 'group',
      projectId: w.projectId,
      title: 'Support thread',
    });
    const row = { room_id: String(room?.id), conversation_id: own.id };
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, conversation_id, thread, kind, actor_kind, actor_key, created_at)
      VALUES (${row.room_id}::uuid, ${w.projectId}::uuid, ${own.id}::uuid, ${thread}, 'message_in', 'member', 'u1', now())`);
    const top = await openConversation({
      adapter: 'rocketchat',
      externalId: `srv ${chat.rid} top`,
      shape: 'group',
      projectId: w.projectId,
      title: 'Support thread',
    });
    await rows(sql`
      INSERT INTO support_actions (room_id, project_id, conversation_id, thread, kind, actor_kind, tool, created_at)
      VALUES (${row.room_id}::uuid, ${w.projectId}::uuid, ${top.id}::uuid, ${thread}, 'message_in', 'core', 'master_tell', now() - interval '1 day')`);
    expect(await threadConversation(row.room_id, thread)).toBe(own.id);
  });
});
