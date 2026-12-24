import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { carryRoomBacklogToMasters } from '../../src/support/master-voice-backlog.js';
import { roomMessagesOwed } from '../../src/support/master-voice-owed.js';
import { threadProjectOf } from '../../src/support/master-voice-reach.js';
import {
  addProjectMember,
  createTestIssue,
  createTestProject,
  rows,
} from '../helpers/factories.js';
import { placeMessage } from '../helpers/placed-message.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { placeOnReach, untilReceived } from '../helpers/support-receiver-turn.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-reach.ts
// @direct-test-of packages/core/src/support/master-voice-backlog.ts
// @direct-test-of packages/core/src/support/inbound.ts
//
// ISS-1885 (REQ-128): one room, three projects. A message is owed to the master of the project it belongs
// to: the thread's (the project whose master already posted there), else the one it names (a slug, or an
// issue key only one project holds), else the room's clarifier (the home project) alone. The live path and
// the conversion backlog choose the same, from the same function. Seen live in #sid-email: sidcorp-mail's
// master answered a sid-desk thread because every master was woken for every message.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let A = ''; // the room's home: the clarifier
let B = '';
let C = '';
let roomId = '';

type Voiced = { projects: string[]; basis: string } | undefined;
const voicedOf = async (id: string): Promise<Voiced> =>
  (
    await rows<{ voiced: Voiced }>(
      sql`SELECT output->'voiced' AS voiced FROM support_actions WHERE external_id = ${id} AND kind = 'message_in'`,
    )
  )[0]?.voiced;
const recorded = async (id: string) => {
  await expect.poll(async () => (await voicedOf(id)) !== undefined, { timeout: 20_000 }).toBe(true);
  return voicedOf(id) as Promise<NonNullable<Voiced>>;
};
const owedTo = async (project: string, id: string) =>
  (await roomMessagesOwed(project)).some((m) => m.messageId === id);
const masterPost = (project: string, thread: string) =>
  db.execute(
    sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input)
        VALUES (${roomId}::uuid, ${A}::uuid, ${thread}, 'routed', 'session', 'master_post',
                ${JSON.stringify({ text: 'đã trả lời', voice: 'master', ...(project === A ? {} : { for: project }) })}::jsonb)`,
  );

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  w.box.receiverModel = placeOnReach;
  A = w.projectId;
  const [home] = await rows<{ org_id: string; slug: string }>(
    sql`SELECT org_id, slug FROM projects WHERE id = ${A}::uuid`,
  );
  const orgId = String(home?.org_id);
  B = (await createTestProject(w.ownerId, { orgId, name: 'Sid Desk' })).id;
  C = (await createTestProject(w.ownerId, { orgId, name: 'Epod' })).id;
  await db.execute(sql`UPDATE projects SET slug = 'sid-desk' WHERE id = ${B}::uuid`);
  await db.execute(sql`UPDATE projects SET slug = 'epod' WHERE id = ${C}::uuid`);
  await addProjectMember(B, w.ownerId, 'owner');
  await addProjectMember(C, w.ownerId, 'owner');
  // ISS-45 is held by A and B (a key alone names no project); ISS-46 by B alone
  const now = new Date();
  await createTestIssue(A, w.ownerId, 45, { status: 'open', createdAt: now });
  await createTestIssue(B, w.ownerId, 45, { status: 'open', createdAt: now });
  await createTestIssue(B, w.ownerId, 46, { status: 'open', createdAt: now });
  await w.bindTarget({
    rids: [chat.rid],
    support: { readers: 'users' },
    masterVoice: { projects: [home?.slug as string, 'sid-desk', 'epod'] },
  });
  [{ id: roomId } = { id: '' }] = await rows<{ id: string }>(
    sql`SELECT id FROM support_rooms WHERE rid = ${chat.rid} AND project_id = ${A}::uuid`,
  );
}, 120_000);

afterAll(() => w.stop());

describe('a message of a room three projects share', () => {
  it('goes to the master whose project the thread is, though the key is held by two projects', async () => {
    const root = await chat.say(chat.bob, 'Xin hỏi về phiếu hỗ trợ.');
    await recorded(root);
    await masterPost(B, root); // sid-desk's master already answered here
    const reply = await chat.say(chat.bob, 'ISS-45 và ISS-46 sao rồi?', root);
    const v = await recorded(reply);
    expect(v).toEqual({ projects: [B], basis: 'thread' });
    await untilReceived();
    expect(await owedTo(B, reply)).toBe(true);
    expect(await owedTo(A, reply)).toBe(false);
    expect(await owedTo(C, reply)).toBe(false);
  });

  it('goes to the project an issue key only one holds names, with no earlier post', async () => {
    const id = await chat.say(chat.bob, 'ISS-46 bao giờ xong?');
    expect(await recorded(id)).toEqual({ projects: [B], basis: 'named' });
    expect(await owedTo(A, id)).toBe(false);
    expect(await owedTo(C, id)).toBe(false);
  });

  it('goes to the project it names by name', async () => {
    const id = await chat.say(chat.bob, 'Bên Epod có tin gì không?');
    expect(await recorded(id)).toEqual({ projects: [C], basis: 'named' });
    expect(await owedTo(A, id)).toBe(false);
  });

  it('with no project signal (a key two hold) goes to the clarifier alone', async () => {
    const id = await chat.say(chat.bob, 'ISS-45 thế nào rồi?');
    expect(await recorded(id)).toEqual({ projects: [A], basis: 'clarifier' });
    await untilReceived();
    expect(await owedTo(A, id)).toBe(true);
    expect(await owedTo(B, id)).toBe(false);
    expect(await owedTo(C, id)).toBe(false);
  });

  it('is carried by the conversion backlog to the projects the receiver placed it on (placement, never a name or a thread owner)', async () => {
    const ids = {
      thread: await chat.say(chat.bob, 'Hỏi tiếp về phiếu.'),
      named: await chat.say(chat.bob, 'ISS-46 đã xong chưa?'),
      none: await chat.say(chat.bob, 'ISS-45 đâu rồi?'),
    };
    await recorded(ids.thread);
    await masterPost(B, ids.thread);
    const followUp = await chat.say(chat.bob, 'Cảm ơn, ISS-45 nữa nhé.', ids.thread);
    const all = [ids.named, ids.none, followUp];
    const live = new Map<string, Voiced>();
    for (const id of all) live.set(id, await recorded(id));
    // the same rows as a room converting would find them: placed by the receiver, no block yet
    await db.execute(
      sql`UPDATE support_actions SET output = (output - 'voiced') || '{"receiver":{"state":"placed","attempt":1}}'::jsonb WHERE external_id IN (${sql.join(
        all.map((id) => sql`${id}`),
        sql`, `,
      )}) AND kind = 'message_in'`,
    );
    // the receiver's placement is what the backlog reads: here it names what the live path chose
    for (const id of all) {
      const [row] = await rows<{ id: string }>(
        sql`SELECT id FROM support_actions WHERE external_id = ${id} AND kind = 'message_in'`,
      );
      await placeMessage(String(row?.id), live.get(id)?.projects ?? []);
    }
    const carried = await carryRoomBacklogToMasters({
      id: roomId,
      bindingId: await bindingId(),
      projectId: A,
    });
    expect(carried.length).toBeGreaterThanOrEqual(all.length);
    // the backlog marks the block it writes (`backlog`), which a live row never carries
    for (const id of all) {
      const { backlog, ...block } = ((await voicedOf(id)) ?? {}) as { backlog?: boolean };
      expect(backlog, id).toBe(true);
      expect(block, id).toEqual({ projects: live.get(id)?.projects, basis: 'placed' });
    }
  });
});

describe('the thread owner is read from what the masters post names, not from a phrase list', () => {
  const post = (project: string, thread: string, text: string, minutesAgo: number) =>
    db.execute(
      sql`INSERT INTO support_actions (room_id, project_id, thread, kind, actor_kind, tool, input, created_at)
          VALUES (${roomId}::uuid, ${A}::uuid, ${thread}, 'routed', 'session', 'master_post',
                  ${JSON.stringify({ text, voice: 'master', ...(project === A ? {} : { for: project }) })}::jsonb,
                  now() - (${minutesAgo} * interval '1 minute'))`,
    );
  const owner = (thread: string) =>
    threadProjectOf([{ id: roomId, projectId: A, rid: chat.rid }], thread);
  const nameOfA = async () =>
    String(
      (await rows<{ name: string }>(sql`SELECT name FROM projects WHERE id = ${A}::uuid`))[0]?.name,
    );

  it('a post that names another project as the owner gives it the thread, whatever its wording', async () => {
    await post(A, 'own-1', '2 việc này do bên SidDesk làm nhé', 30);
    expect(await owner('own-1')).toBe(B);
  });

  it('a post naming its own project and another is a hand-over: the earlier owner stands (the later sidcorp-mail post must not win)', async () => {
    await post(B, 'own-2', 'ISS-46 đang xử lý bên em', 60); // sid-desk's own post (its key is B's alone)
    await post(A, 'own-2', `ISS-45 đến ISS-49 là việc SidDesk, không phải ${await nameOfA()}`, 20);
    expect(await owner('own-2')).toBe(B);
  });

  it('an issue key only one project holds, in a post that names no project, gives the thread to that project', async () => {
    await post(A, 'own-3', 'ISS-46 sẽ xong hôm nay', 10);
    expect(await owner('own-3')).toBe(B);
  });

  it("a post naming no project is its poster's, and a thread with no post has no owner", async () => {
    await post(A, 'own-4', 'đã trả lời anh rồi', 10);
    expect(await owner('own-4')).toBe(A);
    expect(await owner('own-none')).toBeNull();
  });
});

async function bindingId(): Promise<string> {
  const [r] = await rows<{ binding_id: string }>(
    sql`SELECT binding_id FROM support_rooms WHERE id = ${roomId}::uuid`,
  );
  return String(r?.binding_id);
}
