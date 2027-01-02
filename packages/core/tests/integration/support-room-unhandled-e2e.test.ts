import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // the bot's token and the product API's credential are sealed in the integration vault
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { readMasterWork } from '../../src/masters/owed-compose.js';
import { api } from '../helpers/api.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/inbound.ts
// @direct-test-of packages/core/src/masters/owed.ts
// @direct-test-of packages/core/src/masters/owed-drafts.ts
// @direct-test-of packages/core/src/masters/ports-room.ts
// @direct-test-of packages/core/src/support/room-reads.ts
//
// ISS-1046: a member message whose handling threw was dropped with a server log alone: no record
// row, the person heard nothing and the master was never told. Planted with ISS-1041's shape, a bare
// agent member that joined the project before any handle (no door makes one, old data can), whose
// first message is refused HANDLE_HAS_NO_NAME when its thread's conversation opens. The message is
// now recorded on the room as received but not handled, with its code; the person is told in their
// thread that it is kept; and the master's nudge names the room and the cause, once for both.

const w = new SupportWorld();

beforeAll(async () => {
  await w.start();
  await w.bind();
}, 120_000);

afterAll(() => w.stop());

describe('ISS-1046: a member message the room cannot take is never lost silently', () => {
  it('records it with its code, tells the technical channel, and names it once on the master’s nudge', async () => {
    const bare = await createTestUser({ kind: 'agent' });
    await addProjectMember(w.projectId, bare.id, 'member');
    await w.settleWarm();
    // the technical channel is the project's thread in the organization's shared room (ISS-1623): turned on, a notice has a route (ISS-2228)
    await w.bindSharedRoom();
    await w.sharedRoomIs(true);
    const first = await w.chat.say(w.chat.alice, 'The payslip export is blank');
    const second = await w.chat.say(w.chat.alice, 'Still blank today');
    const unhandled = () =>
      rows<{ thread: string; code: string; message: string }>(sql`
        SELECT thread, output->>'code' AS code, input->>'message' AS message FROM support_actions
         WHERE project_id = ${w.projectId}::uuid AND kind = 'refused' AND tool = 'message_unhandled'
         ORDER BY created_at`);
    await expect.poll(async () => (await unhandled()).length, { timeout: 15_000 }).toBe(2);
    expect(await unhandled()).toEqual([
      { thread: first, code: 'HANDLE_HAS_NO_NAME', message: first },
      { thread: second, code: 'HANDLE_HAS_NO_NAME', message: second },
    ]);
    const notices = () =>
      rows<{ lines: string[] }>(sql`
        SELECT input -> 'ownerNotice' -> 'lines' AS lines FROM support_actions
         WHERE kind = 'message_in' AND input -> 'ownerNotice' ->> 'kind' = 'room-notice'
           AND input -> 'ownerNotice' -> 'lines' ->> 0 = ${`room: ${w.chat.rid}`}`);
    await expect.poll(async () => (await notices()).length, { timeout: 15_000 }).toBe(1);
    expect((w.chat as StandInRocketChat).linesIn(w.chat.rid)).toEqual([]);
    const [runner] = await rows<{ device_id: string }>(
      sql`SELECT device_id FROM runners WHERE project_id = ${w.projectId}::uuid LIMIT 1`,
    );
    const { work } = await readMasterWork(String(runner?.device_id), w.projectId);
    // one cause, one line: both messages counted on it, the room named by the id its actions read takes
    const [room] = await rows<{ id: string }>(
      sql`SELECT id FROM support_rooms WHERE rid = ${w.chat.rid} AND project_id = ${w.projectId}::uuid`,
    );
    expect(work.owedLine).toContain(`2 in room ${room?.id}, HANDLE_HAS_NO_NAME`);
    expect(work.owedLine.match(/could not take member messages/g)).toHaveLength(1);
    expect(w.dropped).toEqual([]);
  });
});

const roomOf = async () =>
  String(
    (
      await rows<{ id: string }>(
        sql`SELECT id FROM support_rooms WHERE rid = ${w.chat.rid} AND project_id = ${w.projectId}::uuid`,
      )
    )[0]?.id,
  );
const owedLine = async () => {
  const [runner] = await rows<{ device_id: string }>(
    sql`SELECT device_id FROM runners WHERE project_id = ${w.projectId}::uuid LIMIT 1`,
  );
  return (await readMasterWork(String(runner?.device_id), w.projectId)).work.owedLine;
};

describe('ISS-2288 c182: a refused message is found from the line alone', () => {
  it('names its sender, thread, message and time, gives the filled call that returns it, and leaves once it is taken in', async () => {
    const room = await roomOf();
    await db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, output, created_at)
      VALUES (${room}::uuid, ${w.projectId}::uuid, 'THREADlucy', 'refused', 'core', 'message_unhandled',
              '{"message":"MSGlucy","from":"lucy"}'::jsonb, '{"code":"40P01"}'::jsonb, now() - interval '2 hours')`);
    await db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, created_at)
      SELECT ${room}::uuid, ${w.projectId}::uuid, 'busy', 'message_in', 'member', 'x',
             now() - interval '1 hour' + make_interval(secs => i) FROM generate_series(0, 500) i`);
    const before = await owedLine();
    expect(before).toMatch(
      /1 in room \S+, 40P01: lucy in thread THREADlucy \(message MSGlucy, refused 20\d\d-/,
    );
    const call = before.match(
      /40P01: lucy[^`]*`forge-runner api '([^']*tool=message_unhandled[^']*)'/,
    )?.[1];
    expect(call).toContain(`projects/${w.projectId}/support/rooms/${room}/actions?kind=refused`);
    const read = await api(w.owner, 'GET', `/api/${call}`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(JSON.stringify(read.body)).toContain('MSGlucy');
    await db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, external_id, delivered_at, created_at)
      VALUES (${room}::uuid, ${w.projectId}::uuid, 'THREADlucy', 'message_in', 'member', 'lucy', 'lucy', '{"text":"hi"}'::jsonb,
              'MSGlucy', now(), now() - interval '110 minutes')`);
    const after = await owedLine();
    expect(after).not.toContain('MSGlucy');
    expect(after).not.toContain('40P01');
  });

  it('names the newest five past five, and says how many more', async () => {
    const room = await roomOf();
    await db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, output, created_at)
      SELECT ${room}::uuid, ${w.projectId}::uuid, 'T' || i, 'refused', 'core', 'message_unhandled',
             jsonb_build_object('message', 'M' || i, 'from', 'p' || i), '{"code":"SEVEN"}'::jsonb,
             now() - make_interval(mins => i) FROM generate_series(1, 7) i`);
    const line = await owedLine();
    expect(line).toContain('7 in room');
    expect(line).toContain('p1 in thread T1 (message M1');
    expect(line).toContain('p5 in thread T5');
    expect(line).not.toContain('p6 in thread');
    expect(line).toContain(', and 2 more;');
  });
});

describe('ISS-2288 c184: a room whose receiver fails repeatedly is one alert naming the cause', () => {
  it('tells the master once per room with the cause, and not after the receiver places again', async () => {
    const room = await roomOf();
    await db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, output, created_at)
      SELECT ${room}::uuid, ${w.projectId}::uuid, 't' || i, 'refused', 'core', 'receiver_failed', '{"messages":[]}'::jsonb,
        '{"code":"RECEIVER_FAILED","cause":"the receiver turn ended failed (provider_usage_limit)","posted":false}'::jsonb,
        now() - make_interval(mins => i) FROM generate_series(1, 200) i`);
    const line = await owedLine();
    expect(line.match(/The receiver of room/g)).toHaveLength(1);
    expect(line).toContain(`The receiver of room ${room} failed 200 times`);
    expect(line).toContain('most often: the receiver turn ended failed (provider_usage_limit)');
    expect(line).toContain('stay owed');
    expect(line).toContain('tool=receiver_failed');
    await db.execute(sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, input, output, external_id, created_at)
      VALUES (${room}::uuid, ${w.projectId}::uuid, 't1', 'message_in', 'member', 'x', '{"text":"back"}'::jsonb,
              ${JSON.stringify({ receiver: { state: 'placed', attempt: 1, at: new Date().toISOString() } })}::jsonb, 'placed-again', now())`);
    expect(await owedLine()).not.toContain('The receiver of room');
  });
});
