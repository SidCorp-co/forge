// @direct-test-of packages/core/src/support/delivery.ts
// @direct-test-of packages/core/src/support/room-session-watch.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { toldFailedAnywhere } from '../../src/support/delivery.js';
import { unansweredMessages } from '../../src/support/room-session-watch.js';
import { readThread } from '../../src/support/service.js';
import { roomById } from '../../src/support/store.js';
import { createTestUser, rows } from '../helpers/factories.js';
import { SupportWorld } from '../helpers/support-world.js';

// ISS-1717 criterion 4 (the SQL parts ISS-1678's keeper commit left to unit tests of pure functions):
// the real statements over a real database.
const w = new SupportWorld();
let roomId = '';
let projectId = '';

beforeAll(async () => {
  await w.start();
  await w.bind();
  const [room] = await w.rooms();
  roomId = String(room?.id);
  projectId = String(room?.projectId);
}, 120_000);

afterAll(() => w.stop());

async function message(
  thread: string,
  input: Record<string, unknown>,
  ageMin: number,
  ext: string,
) {
  const [row] = await rows<{ id: string }>(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, input, external_id, created_at)
    VALUES (${roomId}::uuid, ${projectId}::uuid, ${thread}, 'message_in', 'member', 'alice', ${JSON.stringify(input)}::jsonb, ${ext},
            now() - ${ageMin} * interval '1 minute')
    RETURNING id`);
  return String(row?.id);
}

describe('unansweredMessages over the real statement (rule: addressed-elsewhere-is-never-owed)', () => {
  it('owes a message to the bot past the minutes, never one to another agent, a settled one or a young one', async () => {
    const mine = `t-${randomUUID()}`;
    const other = `t-${randomUUID()}`;
    const settled = `t-${randomUUID()}`;
    const young = `t-${randomUUID()}`;
    await message(mine, { text: 'hello?', addressed: 'you' }, 30, `x-${randomUUID()}`);
    await message(other, { text: '@jarvis look', addressed: 'others' }, 30, `x-${randomUUID()}`);
    await message(settled, { text: 'thanks', addressed: 'you' }, 30, `x-${randomUUID()}`);
    await rows(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input)
      VALUES (${roomId}::uuid, ${projectId}::uuid, ${settled}, 'silent', 'session', '{"reason":"thanks"}'::jsonb)`);
    await message(young, { text: 'now?', addressed: 'you' }, 1, `x-${randomUUID()}`);
    const owed = (await unansweredMessages(roomId, 10, new Date(), 'every-message')).map(
      (m) => m.thread,
    );
    expect(owed).toContain(mine);
    expect(owed).not.toContain(other);
    expect(owed).not.toContain(settled);
    expect(owed).not.toContain(young);
  }, 60_000);
});

describe('toldFailedAnywhere over the real statement', () => {
  it('reads a message told through its twin in another room of the group (the same chat message id), and not an unrelated one', async () => {
    // a shared group holds one row per binding for one chat message: the twin lives in another room
    const [twinRoom] = await rows<{ id: string }>(sql`
      INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, kind, principal_user_id)
      SELECT project_id, binding_id, connection_id, ${`twin-${randomUUID()}`}, 'agent', principal_user_id
        FROM support_rooms WHERE id = ${roomId}::uuid
      RETURNING id`);
    const twinRoomId = String(twinRoom?.id);
    const ext = `x-${randomUUID()}`;
    const a = await message(`t-${randomUUID()}`, { text: 'a', addressed: 'you' }, 5, ext);
    const lone = await message(
      `t-${randomUUID()}`,
      { text: 'b', addressed: 'you' },
      5,
      `x-${randomUUID()}`,
    );
    const [twin] = await rows<{ id: string }>(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, input, external_id)
      VALUES (${twinRoomId}::uuid, ${projectId}::uuid, 'th', 'message_in', 'member', 'alice', '{"text":"a"}'::jsonb, ${ext})
      RETURNING id`);
    await rows(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, output)
      VALUES (${twinRoomId}::uuid, ${projectId}::uuid, 'th', 'refused', 'core', 'turn_failed', ${JSON.stringify({ messages: [String(twin?.id)] })}::jsonb)`);
    const told = await toldFailedAnywhere(roomId, [
      { id: a, externalId: ext },
      { id: lone, externalId: 'unrelated' },
    ]);
    expect([...told]).toEqual([a]);
  }, 60_000);
});

// ISS-1726: in an operations room a thread's replies are served, so the keeper's ask is not blind there.
describe('an operations room thread is read with its replies (ISS-1726, rule: operations-thread-serves-replies)', () => {
  it('serves the member message and the reply of the thread the ask names', async () => {
    const principal = await createTestUser();
    const [ops] = await rows<{ id: string }>(sql`
      INSERT INTO support_rooms (project_id, binding_id, connection_id, rid, kind, scope, principal_user_id)
      SELECT project_id, binding_id, connection_id, ${`ops-${randomUUID()}`}, 'operations', 'forge', ${principal.id}::uuid
        FROM support_rooms WHERE id = ${roomId}::uuid
      RETURNING id`);
    const opsId = String(ops?.id);
    await rows(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, external_id)
      VALUES (${opsId}::uuid, ${projectId}::uuid, 'th-ops', 'message_in', 'member', 'alice', 'alice', '{"text":"Is the export slow today?"}'::jsonb, 'm-ops-1')`);
    await rows(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, input)
      VALUES (${opsId}::uuid, ${projectId}::uuid, 'th-ops', 'reply', 'session', '{"text":"Checking now."}'::jsonb)`);
    const room = await roomById(opsId);
    const out = await readThread(room as NonNullable<typeof room>, 'th-ops');
    expect(out.ok).toBe(true);
    const lines = out.ok ? out.value : [];
    expect(lines.map((l) => [l.role, l.text])).toEqual([
      ['user', 'Is the export slow today?'],
      ['assistant', 'Checking now.'],
    ]);
    expect(lines[0]?.id).toBe('m-ops-1');
  }, 60_000);
});
