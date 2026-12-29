import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { readUnprovenRooms, unprovenRoomsLine } from '../../src/masters/owed-unproven-rooms.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestUser, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { supportMaster } from '../helpers/support-master.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/room-setup.ts
// @direct-test-of packages/core/src/support/room-probe.ts
// @direct-test-of packages/core/src/integrations/rocketchat/room-setup.ts
// @direct-test-of packages/core/src/support/room-unproven.ts
// @direct-test-of packages/core/src/masters/owed-unproven-rooms.ts

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;

const setUp = (body: Record<string, unknown>, token = w.owner) =>
  api(token, 'POST', `/api/projects/${w.projectId}/support/room-setups`, {
    people: ['bob'],
    readers: 'users',
    ...body,
  });

const boundRids = async () =>
  (
    await rows<{ rid: string }>(
      sql`SELECT jsonb_array_elements_text(config->'rids') AS rid FROM integration_bindings
           WHERE connection_id = ${w.rcConnectionId}::uuid`,
    )
  ).map((r) => r.rid);

const ridOf = (name: string) =>
  [...chat.groups.made].find(([, g]) => g.name === name)?.[0] as string;

const messagesIn = (rid: string) =>
  rows(sql`SELECT a.id FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
            WHERE r.rid = ${rid} AND a.kind = 'message_in'`);

const step = (body: Record<string, unknown>) =>
  body.details as { step: string; rid: string | null; done: string[] };

async function seatMaster(): Promise<void> {
  const run = randomUUID();
  await db.execute(sql`INSERT INTO pipeline_runs (id, project_id, kind, status)
    VALUES (${run}, ${w.projectId}, 'interactive', 'running')`);
  await db.execute(sql`INSERT INTO agent_sessions
      (id, project_id, user_id, pipeline_run_id, kind, status, device_id, last_heartbeat_at)
    VALUES (${randomUUID()}, ${w.projectId}, ${w.ownerId}, ${run}, 'master', 'running',
      ${w.box.deviceId}, now())`);
}

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  await w.bindTarget({ rids: [chat.rid], masterVoice: { projects: [slug], readers: 'users' } });
  await vi.waitFor(() => expect(chat.subscriptions).toBeGreaterThan(0), { timeout: 15_000 });
}, 120_000);

afterAll(() => w.stop());

describe('one act sets a room up and proves it (ISS-2327)', () => {
  it('planted: with no master placed the proven room is set up, not answered, and the test line reached no one', async () => {
    const res = await setUp({ name: 'new-orders' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const rid = ridOf('new-orders');
    expect(res.body).toMatchObject({
      state: 'set_up_not_answered',
      why: 'set up, not answered: no master is placed for it',
      rid,
      proof: { by: 'round_trip', reused: false },
    });
    expect(await boundRids()).toContain(rid);
    // posted, removed, and only then anyone added
    expect(chat.groups.log.filter((l) => l.includes(rid))).toEqual([
      `post ${rid}`,
      `delete ${rid}`,
      `invite ${rid} bob`,
    ]);
    expect(chat.linesIn(rid)).toEqual([]);
    expect(chat.reactions.map((r) => r.emoji)).toContain(':white_check_mark:');
    expect(await messagesIn(rid)).toEqual([]);
    expect(JSON.stringify(res.body)).not.toContain(chat.bot.authToken);
  });

  it('planted: a binding step that fails is named with what was made, and the room is not reported working', async () => {
    chat.groups.onCreated = async () => {
      await db.execute(sql`UPDATE integration_connections SET active = false
                            WHERE id = ${w.rcConnectionId}::uuid`);
    };
    const res = await setUp({ name: 'half-made' });
    chat.groups.onCreated = null;
    await db.execute(sql`UPDATE integration_connections SET active = true
                          WHERE id = ${w.rcConnectionId}::uuid`);
    const rid = ridOf('half-made');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ROOM_SETUP_BINDING_REFUSED');
    expect(res.body.message).toMatch(/^refused part way/);
    expect(res.body.detail).toContain('CONNECTION_NOT_FOUND');
    expect(step(res.body)).toMatchObject({
      step: 'binding',
      rid,
      done: [`created group half-made (${rid}) with the bot`],
    });
    expect(res.body.state).toBeUndefined();
    expect(await boundRids()).not.toContain(rid);
    expect(chat.groups.log.filter((l) => l.includes(rid))).toEqual([]);
  });

  it('planted: a test line the stream never hands back is refused, nobody is added, and the named rid finishes it', async () => {
    chat.groups.echoOwnPosts = false;
    const res = await setUp({ name: 'deaf-room' });
    chat.groups.echoOwnPosts = true;
    const rid = ridOf('deaf-room');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ROOM_SETUP_ROUND_TRIP_SILENT');
    expect(step(res.body)).toMatchObject({ step: 'round-trip', rid });
    expect(chat.groups.log.filter((l) => l.includes(rid))).toEqual([
      `post ${rid}`,
      `delete ${rid}`,
    ]);

    await seatMaster();
    const again = await setUp({ rid });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect(again.body).toMatchObject({ state: 'working', why: null, rid });
    expect((await boundRids()).filter((r) => r === rid)).toHaveLength(1);
  });

  it('planted: a failed invite keeps the passed round trip, and the finish writes no second test line', async () => {
    chat.groups.inviteRefused = 'bob';
    const res = await setUp({ name: 'no-invite', people: ['alice', 'bob'] });
    chat.groups.inviteRefused = null;
    const rid = ridOf('no-invite');
    expect(res.body.code).toBe('ROOM_SETUP_INVITE_REFUSED');
    expect(step(res.body).done).toContain('added alice');
    const again = await setUp({ rid, people: ['alice', 'bob'] });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect(again.body.proof).toMatchObject({ by: 'round_trip', reused: true });
    expect(chat.groups.log.filter((l) => l === `post ${rid}`)).toHaveLength(1);
    expect(chat.linesIn(rid)).toEqual([]);
  });

  it('planted (ISS-2373): a group that holds people is bound unproven with no test line, and its first member message proves it', async () => {
    const posts = chat.groups.log.length;
    const res = await setUp({ rid: chat.rid2 });
    // today's code refused it ROOM_SETUP_ROOM_HAS_PEOPLE, leaving it bound and unproven with no door
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ state: 'unproven', rid: chat.rid2, proof: null });
    expect(res.body.why).toContain('the first message a member writes there proves it');
    expect(chat.groups.log).toHaveLength(posts);
    expect(chat.linesIn(chat.rid2)).toEqual([]);
    expect(await boundRids()).toContain(chat.rid2);

    // c2: unproven on the room and in the master's brief, with the step that proves it
    const causesOf = async () => {
      const rooms = await api(w.owner, 'GET', `/api/projects/${w.projectId}/support/rooms`);
      const room = (
        rooms.body.rooms as { rid: string; health: { causes: { code: string }[] } }[]
      ).find((r) => r.rid === chat.rid2);
      return room?.health.causes.map((c) => c.code) ?? [];
    };
    expect(await causesOf()).toContain('ROOM_UNPROVEN');
    const brief = async () => unprovenRoomsLine(await readUnprovenRooms(w.projectId));
    expect(await brief()).toContain(`${chat.rid2} (binding`);
    expect(await brief()).toContain('a member writes any message in it');

    await chat.sayIn(chat.rid2, chat.alice, 'is anyone reading this?');
    await vi.waitFor(async () => expect(await messagesIn(chat.rid2)).toHaveLength(1), {
      timeout: 15_000,
    });
    expect(await causesOf()).not.toContain('ROOM_UNPROVEN');
    expect(await brief()).not.toContain(chat.rid2);
    const again = await setUp({ rid: chat.rid2 });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect(again.body.proof).toMatchObject({ by: 'first_message', reused: true });
    expect(again.body.state).not.toBe('unproven');
    expect(chat.groups.log).toHaveLength(posts);
  });

  it('refuses an unknown person before anything is made', async () => {
    const res = await setUp({ name: 'ghost-room', people: ['nobody-here'] });
    expect(res.body.code).toBe('ROOM_SETUP_PERSON_UNKNOWN');
    expect(res.body.message).toMatch(/^refused, nothing written/);
    expect(ridOf('ghost-room')).toBeUndefined();
  });

  it('binds the bot connection the caller names where no voiced binding is on, naming the need first', async () => {
    const flip = (on: boolean) =>
      db.execute(sql`UPDATE integration_bindings SET active = ${on}
                      WHERE connection_id = ${w.rcConnectionId}::uuid AND label = ''`);
    await flip(false);
    const unnamed = await setUp({ name: 'fresh-binding' });
    expect(unnamed.body.code).toBe('ROOM_SETUP_BINDING_REFUSED');
    expect(unnamed.body.detail).toContain('connectionId');
    expect(ridOf('fresh-binding')).toBeUndefined();
    const res = await setUp({ name: 'fresh-binding', connectionId: w.rcConnectionId });
    await flip(true);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.state).toBe('working');
    expect(await boundRids()).toContain(ridOf('fresh-binding'));
  });

  it('takes the project’s own master through the MCP action rooms.setup', async () => {
    const master = await supportMaster(w.projectId);
    const res = await api(
      master.token,
      'POST',
      '/mcp',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'forge_call',
          arguments: {
            action: 'rooms.setup',
            args: {
              projectId: w.projectId,
              name: 'by-mcp',
              people: ['alice'],
              readers: 'users',
            },
          },
        },
      },
      { accept: 'application/json, text/event-stream' },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(JSON.stringify(res.body)).toContain('working');
    expect(await boundRids()).toContain(ridOf('by-mcp'));
  });

  it('refuses a member who is neither an admin of the project nor its master', async () => {
    const u = await createTestUser({ verified: true });
    await addProjectMember(w.projectId, u.id, 'member');
    const res = await setUp({ name: 'not-mine' }, await userToken(u.id));
    expect(res.status).toBe(403);
    expect(ridOf('not-mine')).toBeUndefined();
  });
});
