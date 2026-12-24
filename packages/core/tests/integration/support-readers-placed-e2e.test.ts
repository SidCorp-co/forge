import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { supportActions } from '../../src/db/schema-support.js';
import { postAsMaster } from '../../src/support/master-post.js';
import { readThreadAsMaster } from '../../src/support/master-thread-read.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { ownersOfThread } from '../../src/support/owner-of-thread.js';
import { receiverTurnText } from '../../src/support/receiver-turn.js';
import { routingSignalsOf } from '../../src/support/routing-signals.js';
import { projectReadsThread } from '../../src/support/shared-thread.js';
import { type ActionRow, roomById, roomsOfProject } from '../../src/support/store.js';
import { technicalOwesNote } from '../../src/support/technical-owes.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import { addProjectMember, bindTestRunner, createTestProject, rows } from '../helpers/factories.js';
import { placeMessage } from '../helpers/placed-message.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/shared-thread.ts
// @direct-test-of packages/core/src/support/master-thread-read.ts
// @direct-test-of packages/core/src/support/tree-facts.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/owner-of-thread.ts
// @direct-test-of packages/core/src/support/technical-owes.ts
// @direct-test-of packages/core/src/support/routing-signals.ts
// @direct-test-of packages/core/src/support/thread.ts
//
// ISS-2227: a project the receiver placed a message on (as the one that owes it) reads that message, the thread it
// is in and the decision that placed it, whatever project the room records the thread for; and the project the
// thread is recorded for still sees the message owed, with who claimed it. ISS-2193: a thread two projects record is
// both projects': every reader of the thread takes them all.

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let epod = '';
let mail = '';
let epodRoom = '';
const THREAD_EPOD = 'EPODthread0000001';
const THREAD_MAIL = 'MAILthread0000001';
const THREAD_BOTH = 'BOTHthread0000001';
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

const ownerCaseOf = async (projectId: string, title: string): Promise<string> => {
  const res = await api(w.owner, 'POST', `/api/projects/${projectId}/cases`, {
    title,
    as: 'master',
    message: 'This needs the owner’s decision.',
    seats: [{ role: 'master' }, { role: 'owner' }, { role: 'asker' }],
    waitOn: { role: 'owner' },
    options: [{ label: 'Yes' }, { label: 'No' }],
    recommendation: 'Yes',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return String(res.body.id);
};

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

describe("ISS-2227: the access follows the placement (tonight's case)", () => {
  it('sidcorp-mail, placed on the owner’s message in EPOD’s thread, reads it, and reads the decision that placed it', async () => {
    const id = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: THREAD_EPOD,
      text: 'Sửa cái gì cho bên sidemail đi dùng CF token hôm qua tôi cấp',
      voiced: [mail],
      min: 10,
    });
    const [msg] = await rows<{ id: string }>(
      sql`SELECT cm.id FROM conversation_messages cm JOIN support_actions a ON a.conversation_id = cm.conversation_id AND a.external_id = cm.external_id WHERE a.id = ${id}::uuid`,
    );
    const [conv] = await rows<{ conversation_id: string }>(
      sql`SELECT conversation_id FROM support_actions WHERE id = ${id}::uuid`,
    );
    await db.execute(sql`
      INSERT INTO conversation_decisions (conversation_id, project_id, scope_key, subject, subject_key, statement, decided_by_key, evidence, basis, visibility)
      VALUES (${conv?.conversation_id}::uuid, ${mail}::uuid, 'project', 'who owes the token fix', 'who-owes', 'sidcorp-mail owes it (assumed)',
              'receiver', ARRAY[${msg?.id}::uuid], 'assumption', 'group')`);

    const read = await readThreadAsMaster(
      { userId: w.ownerId, projectId: mail },
      { thread: THREAD_EPOD },
    );
    expect(read.ok, JSON.stringify(read)).toBe(true);
    if (!read.ok) return;
    const post = read.value.posts.find((p) => p.text.includes('CF token'));
    expect(post?.tree?.projects).toEqual([mail]);
    expect(post?.tree?.decisions).toEqual([
      expect.objectContaining({ basis: 'assumption', project: mail }),
    ]);
  });

  it('a thread nothing is placed on the caller in stays another project’s, refused by name', async () => {
    const read = await readThreadAsMaster(
      { userId: w.ownerId, projectId: epod },
      { thread: THREAD_MAIL },
    );
    expect(read.ok).toBe(false);
    expect(JSON.stringify(read)).toContain('SUPPORT_THREAD_UNKNOWN');
  });

  it('the receiver is shown, per candidate project, whether it can read the thread', async () => {
    const [room] = await roomsOfProject(epod).then((r) => r.filter((x) => x.rid === chat.rid3));
    expect(room).toBeTruthy();
    if (!room) return;
    expect(await projectReadsThread(room, THREAD_EPOD, epod)).toBe(true);
    expect(await projectReadsThread(room, THREAD_EPOD, mail)).toBe(true);
    expect(await projectReadsThread(room, THREAD_MAIL, epod)).toBe(false);
  });

  it('the thread’s own project still sees the message owed, with who claimed it, and a post of its answers it', async () => {
    const owed = await roomMessagesOwed(epod);
    const mine = owed.find((m) => m.text.includes('CF token'));
    expect(mine, JSON.stringify(owed)).toBeTruthy();
    expect(mine?.claimedBy).toEqual(['Sidcorp Mail']);
    const theirs = (await roomMessagesOwed(mail)).find((m) => m.text.includes('CF token'));
    expect(theirs?.claimedBy).toBeUndefined();
  });
});

describe('ISS-2193: a thread two projects record is both projects’', () => {
  it('every reader takes both', async () => {
    const epodSlug = await slugOf(epod);
    const mailSlug = await slugOf(mail);
    const bindingOf = async (project: string) =>
      String(
        (
          await rows<{ id: string }>(
            sql`SELECT b.id FROM integration_bindings b WHERE b.project_id = ${project}::uuid AND b.active ORDER BY b.created_at DESC LIMIT 1`,
          )
        )[0]?.id,
      );
    const both = { [epodSlug]: THREAD_BOTH, [mailSlug]: THREAD_BOTH };
    await record(epod, await bindingOf(epod), both);
    const [room] = (await roomsOfProject(epod)).filter((r) => r.rid === chat.rid3);
    if (!room) throw new Error('no shared room');

    const head = {
      id: 'm-both',
      thread: THREAD_BOTH,
      actorKind: 'member',
      actorKey: 'u-owner',
      kind: 'message_in',
    } as ActionRow;
    const routing = (await routingSignalsOf(room, [head])).get('m-both');
    expect(routing).toEqual({ threadProjects: expect.arrayContaining([epodSlug, mailSlug]) });

    const epodCase = await ownerCaseOf(epod, 'EPOD case for the owner');
    const mailCase = await ownerCaseOf(mail, 'Mail case for the owner');
    const note = (await technicalOwesNote(room, THREAD_BOTH)) ?? '';
    expect(note).toContain(epodCase);
    expect(note).toContain(mailCase);

    expect(await ownersOfThread(room, THREAD_BOTH)).toEqual([]);
  });
});

// @direct-test-of packages/core/src/support/receiver-turn.ts
describe('ISS-2227: the receiver line names, per thread, what each candidate project can do with it', () => {
  it('lists the project that reads the thread as reading (as projectReadsThread says of each), each with the credential names it holds', async () => {
    const put = await api(w.owner, 'PUT', `/api/projects/${epod}/secrets/production/cf-token`, {
      value: 'planted-value-7d1e',
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const id = await message({
      roomId: epodRoom,
      projectId: mail,
      thread: THREAD_MAIL,
      text: 'Mail thread question for the reach line',
      voiced: [mail],
      min: 5,
    });
    const [owed] = await db.select().from(supportActions).where(eq(supportActions.id, id));
    const room = await roomById(epodRoom);
    if (!owed || !room) throw new Error('no owed row or room');
    const projects = await Promise.all(
      [epod, mail].map(async (pid) => ({ id: pid, slug: await slugOf(pid), name: null })),
    );
    const { text } = await receiverTurnText(room, [owed], projects);
    const line = text.split('\n').find((l) => l.startsWith('{"receiver"'));
    const reach = (
      JSON.parse(String(line)).receiver.threads as {
        thread: string;
        reach?: { project: string; reads: boolean; credentials: string[] }[];
      }[]
    ).find((t) => t.thread === THREAD_MAIL)?.reach;
    expect(reach, 'the receiver line carries no `reach` for the thread').toBeDefined();
    expect(reach?.find((r) => r.project === mail)).toEqual({
      project: mail,
      reads: true,
      credentials: [],
    });
    expect(reach?.find((r) => r.project === epod)).toEqual({
      project: epod,
      reads: await projectReadsThread(room, THREAD_MAIL, epod),
      credentials: ['cf-token'],
    });
  });
});

describe('ISS-2232: the post follows the placement as the read does', () => {
  it('a master the thread’s message is placed on posts in it; one it is not placed on is refused by name', async () => {
    const text = 'Đã xử lý phần token cho sidemail.';
    const placed = await postAsMaster({ userId: w.ownerId, projectId: mail }, {
      thread: THREAD_EPOD,
      text,
      report: 'placed-answer',
    } as never);
    // red before: SUPPORT_THREAD_UNKNOWN — the placed master could read the thread and not post in it
    expect(JSON.stringify(placed)).not.toContain('SUPPORT_THREAD_UNKNOWN');
    console.log('PLACED POST', JSON.stringify(placed));
    const fenced = await postAsMaster({ userId: w.ownerId, projectId: epod }, {
      thread: THREAD_MAIL,
      text,
      report: 'placed-answer',
    } as never);
    expect(fenced.ok).toBe(false);
    expect(JSON.stringify(fenced)).toContain('SUPPORT_THREAD_UNKNOWN');
  });
});

describe('ISS-2193 criteria 2 and 7: a post settles what it addresses, and only that', () => {
  it('a post naming B leaves the older A owed; a post naming A settles it', async () => {
    const T = 'SETTLEthread00001';
    const a = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: T,
      text: 'OLDER-A',
      voiced: [mail],
      min: 30,
    });
    const b = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: T,
      text: 'LATER-B',
      voiced: [mail],
      min: 25,
    });
    const post = (answers: string[], min: number) =>
      rows(sql`
        INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
        VALUES (${epodRoom}::uuid, ${epod}::uuid, ${T}, 'routed', 'session', 'master_post',
                ${JSON.stringify({ text: 'Đã xong', by: w.ownerId, for: mail, answers })}::jsonb, ${new Date(now - min * MIN).toISOString()}::timestamptz)`);
    await post([b], 20);
    const owed = await roomMessagesOwed(mail);
    // red before: the later post answering B settled every older message, A included
    expect(owed.find((m) => m.id === a)?.answered, JSON.stringify(owed)).toBe(false);
    expect(owed.find((m) => m.id === b)).toBeUndefined();
    await post([a], 10);
    expect((await roomMessagesOwed(mail)).find((m) => m.id === a)).toBeUndefined();
  });
});

describe('ISS-2193 c1/c4, ISS-2227 c3: owed_by is the receiver’s placement, read from the tree in both directions', () => {
  const THREAD_NONE = 'NONEthread0000001';

  it('a message placed on a project in ANOTHER project’s thread of a room the other holds is owed to the placed project and to the thread’s project', async () => {
    // each project records its own thread again (the test before recorded one thread for both)
    const [b] = await rows<{ id: string }>(
      sql`SELECT id FROM integration_bindings WHERE project_id = ${epod}::uuid AND active ORDER BY created_at DESC LIMIT 1`,
    );
    await record(epod, String(b?.id), {
      [await slugOf(epod)]: THREAD_EPOD,
      [await slugOf(mail)]: THREAD_MAIL,
    });
    // mail's thread, in the room epod holds; the receiver voiced it to mail on arrival and placed it on epod
    const id = await message({
      roomId: epodRoom,
      projectId: mail,
      thread: THREAD_MAIL,
      text: 'PLACED-ELSEWHERE hãy làm phần EPOD',
      voiced: [mail],
      placeOn: [epod],
      min: 12,
    });
    const onEpod = (await roomMessagesOwed(epod)).find((m) => m.id === id);
    // red before: the voiced block names mail only, so the placed project's list lacked it
    expect(onEpod, 'owed to the project it was placed on').toBeTruthy();
    const onMail = (await roomMessagesOwed(mail)).find((m) => m.id === id);
    // red before: mail holds no room, so its own thread in epod's shared room was read as no thread
    expect(onMail, 'readable by the thread’s own project').toBeTruthy();
    expect(onMail?.claimedBy).toEqual([expect.any(String)]);
  });

  it('a message with no voiced project at all, placed on a project, is owed to it', async () => {
    const id = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: THREAD_NONE,
      text: 'UNVOICED-PLACED không ai được gọi',
      voiced: [],
      placeOn: [mail],
      min: 11,
    });
    expect(
      (await roomMessagesOwed(mail)).find((m) => m.id === id),
      'placed on mail',
    ).toBeTruthy();
    expect((await roomMessagesOwed(epod)).find((m) => m.id === id)).toBeUndefined();
  });

  it('a row voiced to a project but placed on another outside the first’s own thread is owed to the placement only', async () => {
    const id = await message({
      roomId: epodRoom,
      projectId: epod,
      thread: THREAD_NONE,
      text: 'VOICED-EPOD-PLACED-MAIL',
      voiced: [epod],
      placeOn: [mail],
      min: 10,
    });
    // red before: the voiced block kept it on epod's list
    expect((await roomMessagesOwed(epod)).find((m) => m.id === id)).toBeUndefined();
    expect((await roomMessagesOwed(mail)).find((m) => m.id === id)).toBeTruthy();
  });
});
