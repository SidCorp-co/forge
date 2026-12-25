import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { casesOwedPorts } from '../../src/execution-ports-cases.js';
import { roomAsksLine } from '../../src/masters/owed-room-asks.js';
import { closesRefusal, roomPromisesOwed } from '../../src/support/master-promise.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { roomById } from '../../src/support/store.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { addProjectMember, bindTestRunner, createTestProject, rows } from '../helpers/factories.js';
import { placeMessage } from '../helpers/placed-message.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/thread-answer.ts
// @direct-test-of packages/core/src/support/master-promise.ts
// @direct-test-of packages/core/src/execution-ports-cases.ts
// @direct-test-of packages/core/src/masters/owed-room-asks.ts
// ISS-2193 c1/c7, ISS-2227 c3, ISS-2207 c5: what the live judge of 2026-12-25 (run 84987f15) failed, planted as it was seen.

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let epod = '';
let mail = '';
let epodRoom = '';
const THREAD_EPOD = 'EPODthread0000001';
const THREAD_MAIL = 'MAILthread0000001';
const MIN = 60_000;
const now = Date.now();
let seq = 0;

const slugOf = async (id: string) =>
  String(
    (await rows<{ slug: string }>(sql`SELECT slug FROM projects WHERE id = ${id}::uuid`))[0]?.slug,
  );

async function bindOps(projectId: string, rid: string): Promise<string> {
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
        projectId,
        role: 'service',
        target: { provider: 'rocketchat', rids: [rid], operations: { scope: 'forge' } },
      },
    ],
  });
  expect(rc.status, JSON.stringify(rc.body)).toBe(201);
  await settleOutbox();
  const connection = String((rc.body.connection as { id: string }).id);
  const [b] = await rows<{ id: string }>(
    sql`SELECT id FROM integration_bindings WHERE connection_id = ${connection}::uuid`,
  );
  return String(b?.id);
}

async function record(projectId: string, bindingId: string, threads: Record<string, string>) {
  const path = `/api/projects/${projectId}/bindings/${bindingId}`;
  const got = await api(w.owner, 'GET', path);
  expect(got.status, JSON.stringify(got.body)).toBe(200);
  const document = got.body.document as { target: { operations?: Record<string, unknown> } };
  const put = await api(w.owner, 'PUT', path, {
    baseRevision: got.body.revision,
    document: {
      ...document,
      target: {
        ...document.target,
        operations: {
          ...document.target.operations,
          scope: 'forge',
          threads: { [chat.rid3]: threads },
        },
      },
    },
  });
  expect(put.status, JSON.stringify(put.body)).toBe(200);
}

async function message(o: {
  roomId: string;
  projectId: string;
  thread: string;
  text: string;
  voiced: string[];
  min: number;
  placeOn?: string[];
}): Promise<string> {
  seq += 1;
  const [row] = await rows<{ id: string }>(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
    VALUES (${o.roomId}::uuid, ${o.projectId}::uuid, ${o.thread}, 'message_in', 'member', 'u-owner', 'owner',
            ${JSON.stringify({ text: o.text })}::jsonb,
            ${JSON.stringify({ voiced: { projects: o.voiced, basis: 'placed' }, receiver: { state: 'placed', attempt: 1 } })}::jsonb,
            ${`ext-${seq}`}, ${new Date(now - o.min * MIN).toISOString()}::timestamptz, ${new Date(now - o.min * MIN).toISOString()}::timestamptz)
    RETURNING id`);
  const id = String(row?.id);
  await placeMessage(id, o.placeOn ?? o.voiced, { kind: 'wait', state: 'open' });
  return id;
}

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  epod = w.projectId;
  const [org] = await rows<{ org_id: string }>(
    sql`SELECT org_id FROM projects WHERE id = ${epod}::uuid`,
  );
  mail = (await createTestProject(w.ownerId, { orgId: String(org?.org_id), name: 'Sidcorp Mail' }))
    .id;
  await addProjectMember(mail, w.ownerId, 'owner');
  await bindTestRunner(mail, w.box.deviceId);
  const binding = await bindOps(epod, chat.rid3);
  const threads = {
    [await slugOf(epod)]: THREAD_EPOD,
    [await slugOf(mail)]: THREAD_MAIL,
  };
  await record(epod, binding, threads);
  [{ id: epodRoom } = { id: '' }] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid3} AND project_id = ${epod}::uuid`,
  );
}, 240_000);

afterAll(() => w.stop());

const post = (o: { thread: string; by: string; min: number; answers?: string[] }) =>
  rows(sql`
    INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
    VALUES (${epodRoom}::uuid, ${epod}::uuid, ${o.thread}, 'routed', 'session', 'master_post',
            ${JSON.stringify({ text: 'Đã xong', by: w.ownerId, for: o.by, ...(o.answers ? { answers: o.answers } : {}) })}::jsonb, ${new Date(now - o.min * MIN).toISOString()}::timestamptz)`);

describe('ISS-2193 c7 (97d31c38): a post that names no message settles none', () => {
  it('a later post of the same project in the thread, naming nothing, leaves the older message owed', async () => {
    const T = 'NONAMEthread00001';
    const id = await message({
      roomId: epodRoom,
      projectId: mail,
      thread: T,
      text: 'RELEASE-12-37 request',
      voiced: [mail],
      min: 30,
    });
    await post({ thread: T, by: mail, min: 20 });
    const owed = (await roomMessagesOwed(mail)).find((m) => m.id === id);
    // red before: the post with no `answers` settled every older message of its project in the thread
    expect(owed, 'still owed after a post that names nothing').toBeTruthy();
    expect(owed?.answered).toBe(false);
    await post({ thread: T, by: mail, min: 10, answers: [id] });
    expect((await roomMessagesOwed(mail)).find((m) => m.id === id)).toBeUndefined();
  });
});

describe('ISS-2193 (95eb8814): a post that names a message settles it whichever project’s master wrote it', () => {
  it('the project it was placed on is told another project answered, and is no longer owed it', async () => {
    const T = 'OTHERNAMEDthread1';
    const id = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: T,
      text: 'PLACED-ON-MAIL-ANSWERED-BY-EPOD',
      voiced: [mail],
      min: 15,
    });
    await post({ thread: T, by: epod, min: 5, answers: [id] });
    const line = (await roomMessagesOwed(mail)).find((m) => m.id === id);
    // red before: the post's project is not the message's, so it settled nothing and mail's line read no word of it
    expect(line?.answeredBy, JSON.stringify(line)).toBeTruthy();
  });
});

describe('ISS-2193 (81ffa822…): a row the sweep marked retracted but the receiver still has placed on the project stays owed', () => {
  it('lists it whatever retract mark predates the placement; one placed nowhere stays off', async () => {
    const T = 'RETRACTEDthread01';
    const id = await message({
      roomId: epodRoom,
      projectId: mail,
      thread: T,
      text: 'RETRACTED-BUT-PLACED',
      voiced: [mail],
      min: 20,
    });
    const unplaced = await message({
      roomId: epodRoom,
      projectId: mail,
      thread: T,
      text: 'RETRACTED-UNPLACED',
      voiced: [mail],
      min: 19,
      placeOn: [],
    });
    for (const r of [id, unplaced]) {
      await db.execute(
        sql`UPDATE support_actions SET output = jsonb_set(output, '{voiced,retracted}', '{"issue":"ISS-2207","reason":"carried in error"}'::jsonb) WHERE id = ${r}::uuid`,
      );
    }
    const owed = await roomMessagesOwed(mail);
    // red before: every row carrying `retracted` was left out, whatever its placement
    expect(
      owed.find((m) => m.id === id),
      'placed and retracted',
    ).toBeTruthy();
    expect(owed.find((m) => m.id === unplaced)).toBeUndefined();
  });
});

describe('ISS-2227 c3 (95eb8814): the master shown a message placed on another project is told who claimed it', () => {
  it('heardWithContext keeps the claimer and the owed line says so', async () => {
    const id = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: THREAD_EPOD,
      text: 'CLAIMED-BY-MAIL ask',
      voiced: [epod],
      placeOn: [mail],
      min: 8,
    });
    const asks = await casesOwedPorts.roomAsksOwed?.(epod);
    const ask = asks?.find((a) => a.id === id);
    expect(ask?.heard?.claimedBy, JSON.stringify(ask)).toEqual(['Sidcorp Mail']);
    const line = roomAsksLine(asks);
    // red before: the claimer was dropped and the line said the receiver placed it on this project's point
    expect(line).toContain('Sidcorp Mail also claimed it');
  });
});

describe('ISS-2207 c5: a promise made before the owner field was recorded is charged to the project whose thread it was made in', () => {
  it('is owed by the thread’s project, not by the project that holds the room', async () => {
    const [p] = await rows<{ id: string }>(sql`
      INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
      VALUES (${epodRoom}::uuid, ${epod}::uuid, ${THREAD_MAIL}, 'routed', 'session', 'master_promise',
              ${JSON.stringify({ what: 'legacy promise made in mail’s thread', by: w.ownerId, voice: 'master', dueAt: new Date(now - 3_600_000).toISOString() })}::jsonb, ${new Date(now - 5 * 3_600_000).toISOString()}::timestamptz)
      RETURNING id`);
    // red before: it was filed under the room's project, so the master of that project owed it
    expect((await roomPromisesOwed(epod)).map((x) => x.id)).not.toContain(String(p?.id));
    expect((await roomPromisesOwed(mail)).map((x) => x.id)).toContain(String(p?.id));
    // and its author's closing post is accepted, the room's project's is refused (55cb470f: SUPPORT_PROMISE_UNKNOWN before)
    const room = await roomById(epodRoom);
    if (!room) throw new Error('no room');
    expect(await closesRefusal(room, THREAD_MAIL, String(p?.id), mail)).toBeNull();
    expect(JSON.stringify(await closesRefusal(room, THREAD_MAIL, String(p?.id), epod))).toContain(
      'SUPPORT_PROMISE_UNKNOWN',
    );
  });
});

describe('ISS-2207 c4 (H5YtqRJb): a thread two projects record is owed to both when a message in it is placed on one', () => {
  it('lists the message for the project it was placed on and for the other one that records the thread', async () => {
    const THREAD_BOTH = 'BOTHthread0000001';
    const [b] = await rows<{ id: string }>(
      sql`SELECT id FROM integration_bindings WHERE project_id = ${epod}::uuid AND active ORDER BY created_at DESC LIMIT 1`,
    );
    await record(epod, String(b?.id), {
      [await slugOf(epod)]: THREAD_BOTH,
      [await slugOf(mail)]: THREAD_BOTH,
    });
    const id = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: THREAD_BOTH,
      text: 'SHARED-THREAD placed on epod',
      voiced: [epod],
      min: 6,
    });
    expect(
      (await roomMessagesOwed(epod)).find((m) => m.id === id),
      'the placed project',
    ).toBeTruthy();
    expect(
      (await roomMessagesOwed(mail)).find((m) => m.id === id),
      'the other project of the thread',
    ).toBeTruthy();
  });
});
