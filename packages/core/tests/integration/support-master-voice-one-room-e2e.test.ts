import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { sqlTimestamp } from '../../src/db/sql-timestamp.js';
import { SYNTHETIC_THREADS } from '../../src/support/master-context.js';
import { linkedTo, linkedToEach } from '../../src/support/master-context-linked.js';
import { carryRoomBacklogToMasters } from '../../src/support/master-voice-backlog.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { voicedBlockOf } from '../../src/support/master-voice-reach.js';
import { roomById } from '../../src/support/store.js';
import { api } from '../helpers/api.js';
import { settleOutbox } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestFeedback,
  createTestIssue,
  createTestProject,
  rows,
} from '../helpers/factories.js';
import { placeMessage } from '../helpers/placed-message.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-reach.ts
// @direct-test-of packages/core/src/support/master-voice-backlog.ts
// @direct-test-of packages/core/src/support/master-voice-owed.ts
// @direct-test-of packages/core/src/support/master-context-thread.ts
// @direct-test-of packages/core/src/support/master-context-linked.ts
//
// ISS-1885 (REQ-128, round 3 finding A): a chat room bound by two projects has two room records, and the
// message is owed to ONE master, chosen once for the room: the last master post of the thread on ANY
// record, among the projects of every binding. Seen in #sid-email: sid-desk's binding covered one project
// and always chose sid-desk, sidcorp-mail's looked for a post on its own record and chose sidcorp-mail.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let A = ''; // sidcorp-mail: home of the first record, which also binds epod
let B = ''; // sid-desk: the second record
let E = ''; // epod
let recA = '';
let recB = '';
const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);

async function message(
  room: string,
  thread: string,
  text: string,
  at: Date,
  input: Record<string, unknown> = { addressed: 'you' },
  placedOn?: readonly string[],
) {
  const [row] = await rows<{ id: string }>(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
        VALUES (${room}::uuid, (SELECT project_id FROM support_rooms WHERE id = ${room}::uuid), ${thread}, 'message_in', 'member', 'u-bob', 'bob',
                ${JSON.stringify({ text, ...input })}::jsonb, ${JSON.stringify({ receiver: { state: 'placed', attempt: 1, at: at.toISOString() } })}::jsonb, ${`ext-${text}`}, ${sqlTimestamp(at)}, ${sqlTimestamp(at)}) RETURNING id`,
  );
  if (placedOn && row) await placeMessage(row.id, placedOn);
}
async function post(
  room: string,
  thread: string,
  at: Date,
  forProject?: string,
  said = 'trả lời',
  answers?: string[],
) {
  await db.execute(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
        VALUES (${room}::uuid, (SELECT project_id FROM support_rooms WHERE id = ${room}::uuid), ${thread}, 'routed', 'session', 'master_post',
                ${JSON.stringify({ text: said, voice: 'master', ...(forProject ? { for: forProject } : {}), ...(answers ? { answers } : {}) })}::jsonb, ${sqlTimestamp(at)})`,
  );
}
const owedTo = async (p: string, text: string) =>
  (await roomMessagesOwed(p)).some((m) => m.text === text);

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  A = w.projectId;
  const [home] = await rows<{ org_id: string; slug: string }>(
    sql`SELECT org_id, slug FROM projects WHERE id = ${A}::uuid`,
  );
  const orgId = String(home?.org_id);
  B = (await createTestProject(w.ownerId, { orgId, name: 'Sid Desk' })).id;
  E = (await createTestProject(w.ownerId, { orgId, name: 'Epod' })).id;
  await db.execute(sql`UPDATE projects SET slug = 'sid-desk' WHERE id = ${B}::uuid`);
  await db.execute(sql`UPDATE projects SET slug = 'epod' WHERE id = ${E}::uuid`);
  await addProjectMember(B, w.ownerId, 'owner');
  await addProjectMember(E, w.ownerId, 'owner');
  await w.bindTarget({
    rids: [chat.rid],
    support: { readers: 'users' },
    masterVoice: { projects: [String(home?.slug), 'epod'] },
  });
  const second = await api(w.owner, 'POST', '/api/integration-connections', {
    provider: 'rocketchat',
    displayName: 'Support bot of sid-desk',
    config: { serverUrl: chat.serverUrl },
    secrets: { authToken: chat.bot.authToken, userId: chat.bot.userId },
    bindings: [
      {
        projectId: B,
        role: 'service',
        target: {
          provider: 'rocketchat',
          rids: [chat.rid],
          support: { readers: 'users', answers: 'mentions' },
          masterVoice: { projects: ['sid-desk'] },
        },
      },
    ],
  });
  expect(second.status, JSON.stringify(second.body)).toBe(201);
  await settleOutbox();
  const idOf = async (p: string) => {
    for (let i = 0; i < 60; i++) {
      const [r] = await rows<{ id: string }>(
        sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${p}::uuid`,
      );
      if (r) return r.id;
      await new Promise((ok) => setTimeout(ok, 500));
    }
    throw new Error(`no room record of ${p}`);
  };
  recA = await idOf(A);
  recB = await idOf(B);
}, 150_000);

afterAll(() => w.stop());

describe('a chat room bound by two projects has one choice for a message', () => {
  it('owes it to sid-desk alone where sid-desk posted last, though the post is on the other record', async () => {
    await message(recA, 'T1', 'Phiếu ISS-47 sao rồi?', ago(80 * MIN));
    await post(recB, 'T1', ago(70 * MIN), undefined); // sid-desk's master, stored on its own record
    await post(recA, 'T1', ago(60 * MIN)); // sidcorp-mail's master, earlier... then sid-desk speaks last
    await post(recB, 'T1', ago(50 * MIN));
    const at = ago(10 * MIN);
    const asked = 'Còn ISS-47 thì sao?';
    const blockA = await voicedBlockOf((await roomById(recA)) as never, {
      thread: 'T1',
      text: asked,
      before: new Date(),
    });
    const blockB = await voicedBlockOf((await roomById(recB)) as never, {
      thread: 'T1',
      text: asked,
      before: new Date(),
    });
    expect(blockB).toEqual({ projects: [B], basis: 'thread' });
    expect(blockA).toEqual({ projects: [], basis: 'thread', notYours: true });
    await message(recA, 'T1', asked, at);
    await message(recB, 'T1', asked, at);
    await db.execute(
      sql`UPDATE support_actions SET output = ${JSON.stringify({ voiced: blockA })}::jsonb WHERE room_id = ${recA}::uuid AND input->>'text' = ${asked}`,
    );
    await db.execute(
      sql`UPDATE support_actions SET output = ${JSON.stringify({ voiced: blockB })}::jsonb WHERE room_id = ${recB}::uuid AND input->>'text' = ${asked}`,
    );
    expect(await owedTo(B, asked)).toBe(true);
    expect(await owedTo(A, asked)).toBe(false);
    expect(await owedTo(E, asked)).toBe(false);
  });

  it('is carried by the conversion backlog to the project the receiver placed it on, once across the records', async () => {
    const text = 'Hỏi nữa về T2';
    await message(recA, 'T2', text, ago(40 * MIN), undefined, [B]);
    await message(recB, 'T2', text, ago(40 * MIN), undefined, [B]);
    await post(recB, 'T2', ago(90 * MIN)); // an earlier sid-desk post, before the question
    for (const [id, p] of [
      [recA, A],
      [recB, B],
    ] as const) {
      await carryRoomBacklogToMasters({
        id,
        bindingId: String((await roomById(id))?.bindingId),
        projectId: p,
      });
    }
    const owed = (p: string) => roomMessagesOwed(p).then((o) => o.filter((m) => m.text === text));
    expect(await owed(B)).toHaveLength(1);
    expect(await owed(A)).toHaveLength(0);
    expect(await owed(E)).toHaveLength(0);
  });

  it('is answered when the answer is stored on the other record', async () => {
    const text = 'Hỏi T3';
    await message(recA, 'T3', text, ago(30 * MIN));
    const block = await voicedBlockOf((await roomById(recA)) as never, {
      thread: 'T3',
      text,
      before: new Date(),
    });
    expect(block).toEqual({ projects: [A], basis: 'clarifier' });
    await db.execute(
      sql`UPDATE support_actions SET output = ${JSON.stringify({ voiced: block })}::jsonb WHERE room_id = ${recA}::uuid AND input->>'text' = ${text}`,
    );
    expect(await owedTo(A, text)).toBe(true);
    const asked = (await roomMessagesOwed(A)).find((m) => m.text === text);
    await post(recB, 'T3', ago(5 * MIN), A, 'trả lời', [String(asked?.id)]);
    expect(await owedTo(A, text)).toBe(false);
  });

  it("reads a bare key in a thread the way the choice does: a key two projects hold, or only the other holds, is not the reader's", async () => {
    const now = new Date();
    await createTestIssue(A, w.ownerId, 45, { status: 'open', createdAt: now }); // held by both
    await createTestIssue(B, w.ownerId, 45, { status: 'open', createdAt: now });
    await createTestIssue(A, w.ownerId, 46, { status: 'open', createdAt: now }); // sidcorp-mail's alone
    await createTestIssue(B, w.ownerId, 47, { status: 'open', createdAt: now }); // sid-desk's alone
    const text = 'ISS-45, ISS-46 và ISS-47 đã xong chưa?';
    await message(recA, 'T4', text, ago(20 * MIN));
    await message(recB, 'T4', text, ago(20 * MIN));
    const keysOf = async (room: string) =>
      (
        await linkedTo(
          String((await roomById(room))?.projectId),
          [(await roomById(room)) as never],
          'T4',
        )
      )
        .filter((i) => i.kind === 'issue')
        .map((i) => i.key)
        .sort();
    expect(await keysOf(recA)).toEqual(['ISS-46']);
    expect(await keysOf(recB)).toEqual(['ISS-47']);
  });

  it('names every issue key the thread names, however many, each item once', async () => {
    const now = new Date();
    const seqs = Array.from({ length: 14 }, (_, i) => 300 + i);
    for (const n of seqs)
      await createTestIssue(A, w.ownerId, n, { status: 'open', createdAt: now });
    const text = seqs.map((n) => `ISS-${n}`).join(', ');
    await message(recA, 'T7', text, ago(10 * MIN));
    const keys = (await linkedTo(A, [(await roomById(recA)) as never], 'T7'))
      .filter((i) => i.kind === 'issue')
      .map((i) => i.key);
    expect([...keys].sort()).toEqual(seqs.map((n) => `ISS-${n}`).sort());
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("reads a key two projects hold as the thread project's, and as no one's where the thread has no project", async () => {
    await post(recB, 'T5', ago(60 * MIN)); // sid-desk posted in T5
    const text = 'ISS-45 sao rồi?';
    await message(recA, 'T5', text, ago(30 * MIN));
    await message(recB, 'T5', text, ago(30 * MIN));
    const keysOf = async (room: string, thread: string) =>
      (
        await linkedTo(
          String((await roomById(room))?.projectId),
          [(await roomById(room)) as never],
          thread,
        )
      )
        .filter((i) => i.kind === 'issue')
        .map((i) => i.key);
    expect(await keysOf(recB, 'T5')).toEqual(['ISS-45']);
    expect(await keysOf(recA, 'T5')).toEqual([]);
    // no post in the thread: no thread project, so the held-by-both key names no one (T4, above)
    expect(await keysOf(recB, 'T4')).not.toContain('ISS-45');
  });

  it('owes the project the receiver placed it on, whatever the masters posted in the thread', async () => {
    await post(recB, 'T6', ago(90 * MIN), undefined, 'ISS-47 đã chốt');
    await post(recA, 'T6', ago(50 * MIN), undefined, 'Not mine, nothing to do here');
    const text = 'Hỏi tiếp T6';
    await message(recA, 'T6', text, ago(20 * MIN), undefined, [B]);
    await message(recB, 'T6', text, ago(20 * MIN), undefined, [B]);
    for (const [id, p] of [
      [recA, A],
      [recB, B],
    ] as const)
      await carryRoomBacklogToMasters({
        id,
        bindingId: String((await roomById(id))?.bindingId),
        projectId: p,
      });
    expect(await owedTo(B, text)).toBe(true);
    expect(await owedTo(A, text)).toBe(false);
  });

  it("owes a reply among others as the receiver placed it, once across the room's records (ISS-2193 drops none by mention)", async () => {
    const asked = '@levy kiểm giúp T7';
    const reply = '@thanhnh Dạ xong T7';
    const row = (room: string, key: string, text: string, at: Date, input = {}) =>
      db.execute(
        sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, actor_key, actor_label, input, output, external_id, delivered_at, created_at)
            VALUES (${room}::uuid, (SELECT project_id FROM support_rooms WHERE id = ${room}::uuid), 'T7', 'message_in', 'member', ${`u-${key}`}, ${key},
                    ${JSON.stringify({ text, ...input })}::jsonb, ${JSON.stringify({ voiced: { projects: [A], basis: 'thread' } })}::jsonb,
                    ${`ext-${text}`}, ${sqlTimestamp(at)}, ${sqlTimestamp(at)})`,
      );
    await row(recB, 'thanhnh', asked, ago(40 * MIN), { addressed: 'others' });
    await row(recA, 'thanhnh', asked, ago(40 * MIN));
    await row(recB, 'levy', reply, ago(30 * MIN), { addressed: 'others' });
    await row(recA, 'levy', reply, ago(30 * MIN)); // no stamp on this copy, the block is on it
    expect(await owedTo(A, reply)).toBe(true);
    expect(await owedTo(A, asked)).toBe(true);
  });

  it("leaves the owed- notice threads core opens out of the door's other-thread lists", () => {
    expect(SYNTHETIC_THREADS.prefix).toContain('owed-');
  });
});

describe('feedback keys in a room several projects share', () => {
  it('links an FB key only where it is the reader’s, by the issue keys’ rule (ISS-2400 c7, FB-1708)', async () => {
    const [home] = await rows<{ org_id: string }>(
      sql`SELECT org_id FROM projects WHERE id = ${A}::uuid`,
    );
    const C = (await createTestProject(w.ownerId, { orgId: String(home?.org_id), name: 'CEO' })).id;
    await db.execute(sql`UPDATE projects SET slug = 'ceo-dashboard' WHERE id = ${C}::uuid`);
    const issue = await createTestIssue(A, w.ownerId, 165, {
      status: 'open',
      createdAt: new Date(),
    });
    await createTestFeedback(A, w.ownerId, 2, [issue.id]);
    await createTestFeedback(C, w.ownerId, 2);
    await createTestFeedback(A, w.ownerId, 5);
    await createTestFeedback(B, w.ownerId, 5);
    await createTestFeedback(B, w.ownerId, 6);
    await createTestFeedback(A, w.ownerId, 7);
    await createTestFeedback(A, w.ownerId, 8);
    await db.execute(sql`
      INSERT INTO support_feedback_links (feedback_id, room_id, project_id, thread, last_phase)
      SELECT id, ${recA}::uuid, ${A}::uuid, 'T8', 'new' FROM feedback WHERE project_id = ${A}::uuid AND fb_seq = 8`);
    await message(
      recA,
      'T8',
      'Anh làm giúp FB-2 và REQ-1 của ceo-dashboard trên forge-dev nhé',
      ago(9 * MIN),
    );
    await message(recA, 'T8', 'Còn FB-5, FB-6 và FB-7 thì sao?', ago(8 * MIN));
    const keys = async (thread: string) =>
      (await linkedToEach(A, [(await roomById(recA)) as never], [thread]))
        .get(thread)
        ?.map((i) => i.key)
        .sort();
    expect(await keys('T8')).toEqual(['FB-7', 'FB-8']);
    expect(
      (await linkedTo(A, [(await roomById(recA)) as never], 'T8')).map((i) => i.key).sort(),
    ).toEqual(['FB-7', 'FB-8']);
    await post(recA, 'T8', ago(MIN));
    expect(await keys('T8')).toEqual(['FB-5', 'FB-7', 'FB-8']);
  });
});
