import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { casesOwedPorts } from '../../src/execution-ports-cases.js';
import { roomAsksLine } from '../../src/masters/owed-room-asks.js';
import { postAsMaster } from '../../src/support/master-post.js';
import { owedListOf } from '../../src/support/master-settle.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { recordedResultsOn } from '../../src/support/replay-store.js';
import { declareSupportRooms } from '../../src/support/rooms.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { addProjectMember, bindTestRunner, createTestProject, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/owed-reach.ts
// @direct-test-of packages/core/src/support/post-reach.ts
// ISS-2288 c106 (FB-1434): a waiting room message is owed only to a project that can post in its room
// now, by the rule the post door refuses on.

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let first = '';
let second = '';
const bindings = new Map<string, string>();
const THREAD = 'REACHthread000001';

async function bindOps(projectId: string, rid: string): Promise<void> {
  const rc = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Babo',
    config: {
      serverUrl: chat.serverUrl,
      role: {
        name: 'babo',
        persona: 'You are Babo. You coordinate delivery for the team.',
        grants: ['read'],
      },
    },
    secrets: { authToken: chat.bot.authToken, userId: chat.bot.userId },
    bindings: [
      {
        projectId,
        role: 'service',
        target: { provider: 'rocketchat', rids: [rid], operations: { scope: 'project' } },
      },
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  await settleOutbox();
  const connection = String((rc.body.connection as { id: string }).id);
  const [b] = await rows<{ id: string }>(
    sql`SELECT id FROM integration_bindings WHERE connection_id = ${connection}::uuid`,
  );
  bindings.set(projectId, String(b?.id));
}

const stopNaming = (projectId: string) =>
  db.execute(
    sql`UPDATE integration_bindings SET config = jsonb_set(config, '{rids}', '["another-room"]'::jsonb) WHERE id = ${bindings.get(projectId)}::uuid`,
  );

const owedIds = async (projectId: string) =>
  (await roomMessagesOwed(projectId)).filter((m) => m.thread === THREAD).map((m) => m.id);

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  first = w.projectId;
  const [org] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${first}::uuid`,
  );
  second = (await createTestProject(w.ownerId, { orgId: String(org?.org_id), name: 'Mail desk' }))
    .id;
  await addProjectMember(second, w.ownerId, 'owner');
  await bindTestRunner(second, w.box.deviceId);
  await bindOps(first, chat.rid3);
  // two bindings on one group, as sid-email had: the write door refuses a second answerer, so the
  // second is bound elsewhere and pointed at the group after
  await bindOps(second, 'GRPspare');
  await db.execute(
    sql`UPDATE integration_bindings SET config = jsonb_set(config, '{rids}', ${JSON.stringify([chat.rid3])}::jsonb) WHERE id = ${bindings.get(second)}::uuid`,
  );
  await declareSupportRooms(second);
}, 240_000);

afterAll(() => w.stop());

describe('ISS-2288 c106: a waiting message is owed only to a project that can post in its room', () => {
  it('moves to the project whose binding names the room, and reads undeliverable where none does', async () => {
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid3} AND project_id = ${first}::uuid`,
    );
    const at = new Date(Date.now() - 30 * 60_000).toISOString();
    const [row] = await rows<{ id: string }>(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
      VALUES (${room?.id}::uuid, ${first}::uuid, ${THREAD}, 'message_in', 'member', 'u-owner', 'owner',
              ${JSON.stringify({ text: 'FB-28 is live, can you check?' })}::jsonb,
              ${JSON.stringify({ voiced: { projects: [first], basis: 'only' } })}::jsonb,
              'reach-ext-1', ${at}::timestamptz, ${at}::timestamptz)
      RETURNING id`);
    const id = String(row?.id);
    expect(await owedIds(first), 'owed to the project it was voiced to').toEqual([id]);
    expect(await owedIds(second)).toEqual([]);

    expect(await recordedResultsOn(chat.rid3, [THREAD]), 'nothing answered yet').toEqual(new Map());
    await stopNaming(first);
    const refused = await postAsMaster(
      { userId: w.ownerId, projectId: first },
      { rid: chat.rid3, thread: THREAD, text: 'checking', answers: [id] },
    );
    expect(refused.ok ? null : refused.refusals[0]?.code).toBe('SUPPORT_ROOM_SWITCHED_OFF');
    expect(await owedIds(first), 'still owed to a project whose post is refused').toEqual([]);
    expect(await owedIds(second), 'owed to the project whose binding names the room').toEqual([id]);
    expect(roomAsksLine((await casesOwedPorts.roomAsksOwed?.(second)) ?? [])).toContain(id);

    await db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
      VALUES (${room?.id}::uuid, ${second}::uuid, 'REACHthread000002', 'routed', 'session', 'master_post', '{"text":"done"}'::jsonb, ${at}::timestamptz)`);
    const results = await recordedResultsOn(chat.rid3, ['REACHthread000002', THREAD]);
    expect([...results.keys()]).toEqual(['REACHthread000002']);
    await stopNaming(second);
    expect(await owedIds(second)).toEqual([]);
    const listed = (await owedListOf(first, { thread: THREAD })).find((m) => m.id === id);
    expect(listed?.undeliverable, 'never dropped in silence').toContain(chat.rid3);
    const line = roomAsksLine((await casesOwedPorts.roomAsksOwed?.(first)) ?? []);
    expect(line).toContain(`UNDELIVERABLE: 1 waiting message`);
    expect(line).toContain(id);
  });
});
