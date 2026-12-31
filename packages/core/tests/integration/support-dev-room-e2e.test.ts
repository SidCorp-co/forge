import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { projectDevRoomsOf } from '../../src/integrations/rocketchat/index.js';
import { readRoomIncidents, roomIncidentsLine } from '../../src/masters/owed-room-incidents.js';
import { handOwnerNotice } from '../../src/support/owner-notice.js';
import { ownerRoundPort } from '../../src/support/owner-round.js';
import { workingRoomOf } from '../../src/support/project-thread.js';
import { incidentOwnersOf } from '../../src/support/room-incident-store.js';
import { tellIncident } from '../../src/support/room-incident-tell.js';
import { alarmUnanswered } from '../../src/support/room-unanswered.js';
import { declareSupportRooms } from '../../src/support/rooms.js';
import { insertAction, type RoomRow, roomsOfProject } from '../../src/support/store.js';
import { api } from '../helpers/api.js';
import { createTestProject, rows } from '../helpers/factories.js';
import { AgentWorld } from '../helpers/support-agent-world.js';
import { code } from '../helpers/support-channel.js';
import { supportMaster } from '../helpers/support-master.js';

// @direct-test-of packages/core/src/support/project-thread.ts
// @direct-test-of packages/core/src/support/owner-round.ts
// @direct-test-of packages/core/src/support/notice-project.ts
// @direct-test-of packages/core/src/support/room-unanswered.ts
// @direct-test-of packages/core/src/support/room-incident-tell.ts
// @direct-test-of packages/core/src/support/room-incident-word.ts
// @direct-test-of packages/core/src/support/room-incident-stop.ts
// @direct-test-of packages/core/src/support/room-incident-store.ts
// @direct-test-of packages/core/src/support/room-incident-routes.ts
// @direct-test-of packages/core/src/support/room-incident-note.ts
// @direct-test-of packages/core/src/support/technical-channel.ts
// @direct-test-of packages/core/src/integrations/rocketchat/binding.ts
// ISS-2288 (owner 2026-12-28): a project's own dev room, read from its binding, before the shared room.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new AgentWorld();
let shared = '';
let sharedBinding = '';
let sibling = '';
let slug = '';
const dev = () => w.stand.rid4;
const OWN_THREAD = 'T-iss2288-own';

const handed = (kind: string, needle: string) =>
  rows<{ rid: string; about: string }>(sql`
    SELECT r.rid, a.input->'ownerNotice'->>'projectId' AS about
      FROM support_actions a JOIN support_rooms r ON r.id = a.room_id
     WHERE a.kind = 'message_in' AND a.input->'ownerNotice'->>'kind' = ${kind}
       AND a.input::text LIKE ${`%${needle}%`}`);

const notice = (projectId: string, needle: string) =>
  handOwnerNotice({ projectId, kind: 'room-notice', key: needle, lines: [needle], ask: 'tell' });

beforeAll(async () => {
  await w.openAgent({ sharedRoom: true });
  shared = w.stand.rid3;
  sharedBinding = w.sharedBindingId;
  [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  const [home] = await rows<{ project_id: string }>(
    sql`SELECT project_id FROM integration_bindings WHERE id = ${sharedBinding}::uuid`,
  );
  sibling = String(home?.project_id);
  await db.execute(
    sql`UPDATE project_config_documents SET document = document - 'technicalChannel', revision = revision + 1 WHERE project_id = ${w.projectId}`,
  );
  await db.execute(sql`UPDATE integration_bindings
    SET config = jsonb_set(config, '{operations,threads}', ${JSON.stringify({ [shared]: { [slug]: OWN_THREAD } })}::jsonb)
    WHERE id = ${sharedBinding}::uuid`);
}, 120_000);

afterAll(() => w.stop());

describe('before any dev room is bound', () => {
  it("keeps each project's owner round and notices in its thread of the shared room", async () => {
    expect(await projectDevRoomsOf(sibling, 'any')).toEqual([]);
    expect((await workingRoomOf(sibling))?.rid).toBe(shared);
    expect((await workingRoomOf(w.projectId))?.rid).toBe(shared);
    expect(await ownerRoundPort.threadOf(w.projectId)).toMatchObject({ ok: true, rid: shared });
    await notice(w.projectId, 'no-dev-room-notice');
    expect(await handed('room-notice', 'no-dev-room-notice')).toEqual([
      { rid: shared, about: w.projectId },
    ]);
  });
});

describe("the shared room's home project, whose one binding keeps a dev room to it alone", () => {
  beforeAll(async () => {
    await db.execute(sql`UPDATE integration_bindings SET config = jsonb_set(jsonb_set(config,
      '{rids}', ${JSON.stringify([shared, dev()])}::jsonb),
      '{operations,rooms}', ${JSON.stringify({ [dev()]: { scope: 'project' } })}::jsonb)
      WHERE id = ${sharedBinding}::uuid`);
    await declareSupportRooms(sibling);
    expect(
      (await roomsOfProject(sibling)).find((r) => r.rid === dev())?.scope,
      'the dev room is declared kept to its home',
    ).toBe('project');
  });

  it('planted: reads the dev room from the binding, and takes its owner round and notices there', async () => {
    expect(await projectDevRoomsOf(sibling, 'any')).toEqual([
      { bindingId: sharedBinding, rid: dev(), thread: null },
    ]);
    expect((await workingRoomOf(sibling))?.rid).toBe(dev());
    const round = await ownerRoundPort.threadOf(sibling);
    expect(round, JSON.stringify(round)).toMatchObject({ ok: true, rid: dev() });
    await notice(sibling, 'kept-room-notice');
    expect(await handed('room-notice', 'kept-room-notice')).toEqual([
      { rid: dev(), about: sibling },
    ]);
  });

  it('leaves another project, which binds no dev room, in its thread of the shared room', async () => {
    expect((await workingRoomOf(w.projectId))?.rid).toBe(shared);
    expect(await ownerRoundPort.threadOf(w.projectId)).toMatchObject({ ok: true, rid: shared });
    await notice(w.projectId, 'other-project-notice');
    expect(await handed('room-notice', 'other-project-notice')).toEqual([
      { rid: shared, about: w.projectId },
    ]);
  });
});

describe("a notice about another project's thread of the shared room", () => {
  let room: RoomRow | undefined;
  let toldMaster = '';
  let thirdMaster = '';
  let third = '';
  beforeAll(async () => {
    room = (await roomsOfProject(sibling)).find((r) => r.rid === shared);
    toldMaster = (await supportMaster(w.projectId)).token;
    const [home] = await rows<{ org_id: string }>(
      sql`SELECT org_id FROM projects WHERE id = ${w.projectId}::uuid`,
    );
    third = (await createTestProject(w.ownerId, { orgId: String(home?.org_id) })).id;
    thirdMaster = (await supportMaster(third)).token;
  });
  afterAll(() =>
    db.execute(sql`DELETE FROM master_stand_downs WHERE project_id = ${w.projectId}::uuid`),
  );

  /** A member's message in the project's own thread of the shared room, waiting six minutes. */
  async function waiting(external: string): Promise<void> {
    if (!room) throw new Error('the shared room was not declared for its home project');
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: null,
      thread: OWN_THREAD,
      kind: 'message_in',
      actorKind: 'member',
      actorKey: 'U-bob',
      actorLabel: 'bob',
      externalId: external,
    });
    await db.execute(sql`UPDATE support_actions SET created_at = now() - interval '6 minutes'
      WHERE external_id = ${external} AND kind = 'message_in'`);
  }

  it("planted: an unanswered message goes to the project whose thread it is, never the room's project", async () => {
    expect(room?.projectId).toBe(sibling);
    await waiting('M-iss2288-placed');
    await alarmUnanswered();
    const told = await handed('room-unanswered', 'M-iss2288-placed');
    expect(told.map((t) => t.about)).toEqual([w.projectId]);
    expect(told.map((t) => t.about)).not.toContain(sibling);
  });

  it("goes to the room's project only where nobody of the thread's project is placed to take it", async () => {
    await db.execute(sql`
      INSERT INTO master_stand_downs (project_id, stood_down_by, stood_down_at, why, seen_at)
      VALUES (${w.projectId}::uuid, 'the owner', now(), 'quota', now())`);
    try {
      await waiting('M-iss2288-absent');
      await alarmUnanswered();
      expect(await handed('room-unanswered', 'M-iss2288-absent')).toEqual([
        { rid: dev(), about: sibling },
      ]);
    } finally {
      await db.execute(sql`DELETE FROM master_stand_downs WHERE project_id = ${w.projectId}::uuid`);
    }
  });

  it("planted: a room incident in another project's thread is told to that project", async () => {
    if (!room) throw new Error('the shared room was not declared for its home project');
    const [incident] = await rows<{ id: string }>(sql`
      INSERT INTO support_room_incidents (project_id, room_id, binding_id, rid, thread, signal, subject_key, quotes, thread_link)
      VALUES (${sibling}::uuid, ${room.id}::uuid, ${sharedBinding}::uuid, ${shared}, ${OWN_THREAD}, 'complaint',
              'iss2288-incident', '[]'::jsonb, 'https://chat.example/thread')
      RETURNING id`);
    const id = String(incident?.id);
    await tellIncident(id);
    const told = await handed('room-incident', id);
    expect(told.map((t) => t.about)).toEqual([w.projectId]);
    const [note] = await rows<{ note: string }>(sql`
      SELECT input->>'note' AS note FROM support_actions
       WHERE kind = 'message_in' AND input->'ownerNotice'->>'kind' = 'room-incident' AND input::text LIKE ${`%${id}%`}`);
    expect(note?.note).toContain(`/api/projects/${w.projectId}/support/room-incidents/${id}/word`);
  });

  it("planted: the told master records the owner's word on it through its own project, and a third project's master is refused by name", async () => {
    if (!room) throw new Error('the shared room was not declared for its home project');
    const [incident] = await rows<{ id: string }>(sql`
      INSERT INTO support_room_incidents (project_id, room_id, binding_id, rid, thread, signal, subject_key, quotes, thread_link)
      VALUES (${sibling}::uuid, ${room.id}::uuid, ${sharedBinding}::uuid, ${shared}, ${OWN_THREAD}, 'complaint',
              'iss2288-word', '[]'::jsonb, 'https://chat.example/thread')
      RETURNING id`);
    const id = String(incident?.id);
    const [owner] = await incidentOwnersOf(sibling);
    const [conversation] = await rows<{ id: string }>(
      sql`INSERT INTO conversations (adapter, external_id, shape) VALUES ('rocketchat', 'iss2288-word', 'group') RETURNING id`,
    );
    await db.execute(sql`INSERT INTO conversation_messages (conversation_id, seq, role, content, external_id, author_user_id)
      VALUES (${conversation?.id}::uuid, 1, 'user', 'cho chạy tiếp', 'W-iss2288-owner', ${owner}::uuid)`);
    const word = (token: string, project: string) =>
      api(token, 'POST', `/api/projects/${project}/support/room-incidents/${id}/word`, {
        word: 'cho chạy tiếp',
        message: 'W-iss2288-owner',
      });
    const strayed = await word(thirdMaster, third);
    expect(code(strayed.body), JSON.stringify(strayed.body)).toBe('ROOM_INCIDENT_UNKNOWN');
    const fenced = await word(thirdMaster, sibling);
    expect(fenced.status, JSON.stringify(fenced.body)).toBeGreaterThanOrEqual(400);
    const ok = await word(toldMaster, w.projectId);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const [state] = await rows<{ state: string }>(
      sql`SELECT state FROM support_room_incidents WHERE id = ${id}::uuid`,
    );
    expect(state?.state).toBe('resumed');
  });

  it("planted (ISS-2181 c4): the thread's project lists the incident with its quotes, and records the stop and the word at the doors its pass brief names", async () => {
    if (!room) throw new Error('the shared room was not declared for its home project');
    const quote = {
      messageId: 'Q-c4-complaint',
      thread: OWN_THREAD,
      author: 'bob',
      text: 'Trả lời kiểu này chán quá',
      at: new Date().toISOString(),
    };
    const [incident] = await rows<{ id: string }>(sql`
      INSERT INTO support_room_incidents (project_id, room_id, binding_id, rid, thread, signal, subject_key, quotes, thread_link)
      VALUES (${sibling}::uuid, ${room.id}::uuid, ${sharedBinding}::uuid, ${shared}, ${OWN_THREAD}, 'complaint',
              'iss2181-c4', ${JSON.stringify([quote])}::jsonb, 'https://chat.example/thread')
      RETURNING id`);
    const id = String(incident?.id);
    const [binding] = await rows<{ config: unknown }>(
      sql`SELECT config FROM integration_bindings WHERE id = ${sharedBinding}::uuid`,
    );
    await db.execute(sql`UPDATE integration_bindings
      SET config = config || ${JSON.stringify({ masterVoice: { projects: [slug] } })}::jsonb
      WHERE id = ${sharedBinding}::uuid`);
    try {
      const listed = await api(
        toldMaster,
        'GET',
        `/api/projects/${w.projectId}/support/room-incidents`,
      );
      expect(listed.status, JSON.stringify(listed.body)).toBe(200);
      const mine = (listed.body.incidents as { id: string; quotes: unknown[] }[]).find(
        (i) => i.id === id,
      );
      // red before: the list answered only the room's home project
      expect(mine?.quotes).toEqual([quote]);

      const [owner] = await incidentOwnersOf(sibling);
      const [conversation] = await rows<{ id: string }>(
        sql`INSERT INTO conversations (adapter, external_id, shape) VALUES ('rocketchat', 'iss2181-c4', 'group') RETURNING id`,
      );
      const said = async (seq: number, external: string, text: string) => {
        await db.execute(sql`INSERT INTO conversation_messages (conversation_id, seq, role, content, external_id, author_user_id)
          VALUES (${conversation?.id}::uuid, ${seq}, 'user', ${text}, ${external}, ${owner}::uuid)`);
        await insertAction({
          roomId: room?.id ?? '',
          projectId: sibling,
          conversationId: null,
          thread: OWN_THREAD,
          kind: 'message_in',
          actorKind: 'member',
          actorKey: 'U-owner',
          actorLabel: 'owner',
          externalId: external,
        });
      };
      const brief = async () => roomIncidentsLine(await readRoomIncidents(w.projectId));
      const door = (text: string, kind: 'stop' | 'word') =>
        new RegExp(`/?(?:api/)?projects/[^/\\s]+/support/room-incidents/${id}/${kind}`).exec(
          text,
        )?.[0];

      await said(1, 'S-c4-stop', 'dừng');
      const stopDoor = door(await brief(), 'stop');
      expect(stopDoor).toBe(`/api/projects/${w.projectId}/support/room-incidents/${id}/stop`);
      const stopped = await api(toldMaster, 'POST', String(stopDoor), {
        message: 'S-c4-stop',
        word: 'dừng',
      });
      expect(stopped.status, JSON.stringify(stopped.body)).toBe(201);

      await said(2, 'W-c4-word', 'cho chạy tiếp');
      const wordDoor = door(await brief(), 'word');
      expect(wordDoor).toBe(`projects/${w.projectId}/support/room-incidents/${id}/word`);
      const word = await api(toldMaster, 'POST', `/api/${wordDoor}`, {
        word: 'cho chạy tiếp',
        message: 'W-c4-word',
      });
      expect(word.status, JSON.stringify(word.body)).toBe(200);
      const [state] = await rows<{ state: string; stopped_by: string | null }>(
        sql`SELECT state, stopped_by FROM support_room_incidents WHERE id = ${id}::uuid`,
      );
      expect(state).toEqual({ state: 'resumed', stopped_by: owner });
    } finally {
      await db.execute(sql`UPDATE integration_bindings SET config = ${JSON.stringify(binding?.config)}::jsonb
        WHERE id = ${sharedBinding}::uuid`);
    }
  });
});

describe('ISS-2288 c147: the unanswered alarm owes only what the room session owes', () => {
  async function planted(thread: string, external: string, input: object, minutes = 6) {
    const room = (await roomsOfProject(sibling)).find((r) => r.rid === shared);
    if (!room) throw new Error('the shared room was not declared for its home project');
    await insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId: null,
      thread,
      kind: 'message_in',
      actorKind: 'member',
      actorKey: 'U-bob',
      actorLabel: 'bob',
      externalId: external,
      input,
    });
    await db.execute(sql`UPDATE support_actions SET created_at = now() - make_interval(mins => ${minutes})
      WHERE external_id = ${external} AND kind = 'message_in'`);
  }

  it('planted: a message @-naming another person raises no alarm, while a plain one beside it does', async () => {
    await planted('T-c147-others', 'M-c147-others', {
      addressed: 'others',
      text: '@jarvis đơn 12 sao rồi?',
    });
    await planted('T-c147-plain', 'M-c147-plain', {
      addressed: 'nobody',
      text: 'Shop không đăng nhập được',
    });
    await alarmUnanswered();
    expect(await handed('room-unanswered', 'M-c147-others')).toEqual([]);
    expect(await handed('room-unanswered', 'M-c147-plain')).toHaveLength(1);
  });

  it('planted: a message that waits on no answer (a core thread) raises no alarm', async () => {
    await planted('release:c147', 'M-c147-core', { addressed: 'nobody', text: 'ok' });
    await alarmUnanswered();
    expect(await handed('room-unanswered', 'M-c147-core')).toEqual([]);
  });

  it('planted: the talk of a thread opened to someone else raises no alarm', async () => {
    await planted(
      'T-c147-jarvis',
      'M-c147-asked',
      { addressed: 'others', text: '@jarvis đơn 13?' },
      8,
    );
    await planted('T-c147-jarvis', 'M-c147-reply', { addressed: 'nobody', text: 'Dạ đã giao' });
    await alarmUnanswered();
    expect(await handed('room-unanswered', 'M-c147-asked')).toEqual([]);
    expect(await handed('room-unanswered', 'M-c147-reply')).toEqual([]);
  });
});
