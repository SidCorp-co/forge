import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { db } from '../../src/db/client.js';
import { addProjectMember, createTestProject, rows } from '../helpers/factories.js';
import type { StandInRocketChat } from '../helpers/support-chat-server.js';
import { SupportWorld } from '../helpers/support-world.js';

// @direct-test-of packages/core/src/support/master-voice-reach.ts
//
// FB-1805 (galewshot, 2026-12-30): a member's answer in project B's own recorded thread of a shared room
// whose home is A, B absent from `masterVoice.projects`, was owed to A and the receiver was not offered B.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let chat: StandInRocketChat;
let B = '';
let threadB = '';
let offered: string[] = [];

const voicedOf = async (messageId: string) => {
  await expect
    .poll(
      async () =>
        (
          await rows<{ projects: string[] | null }>(
            sql`SELECT output->'voiced'->'projects' AS projects FROM support_actions WHERE kind = 'message_in' AND external_id = ${messageId}`,
          )
        )[0]?.projects ?? null,
      { timeout: 15_000 },
    )
    .not.toBeNull();
  const [row] = await rows<{ projects: string[] }>(
    sql`SELECT output->'voiced'->'projects' AS projects FROM support_actions WHERE kind = 'message_in' AND external_id = ${messageId}`,
  );
  return row?.projects;
};

beforeAll(async () => {
  await w.start();
  chat = w.chat as StandInRocketChat;
  const [home] = await rows<{ org_id: string; slug: string }>(
    sql`SELECT org_id, slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  B = (await createTestProject(w.ownerId, { orgId: String(home?.org_id), name: 'Galewshot' })).id;
  await db.execute(sql`UPDATE projects SET slug = 'galewshot' WHERE id = ${B}::uuid`);
  await addProjectMember(B, w.ownerId, 'owner');
  threadB = chat.wroteWhileAway(chat.rid, chat.alice, 'Forge-Communicate: galewshot', new Date(), {
    bot: true,
  });
  await w.bindTarget({
    rids: [chat.rid],
    operations: { scope: 'forge', threads: { [chat.rid]: { galewshot: threadB } } },
    masterVoice: { projects: [String(home?.slug)] },
  });
  w.box.receiverModel = async (turn) => {
    offered = turn.projects.map((p) => p.id);
  };
}, 120_000);

afterAll(() => w.stop());

describe('a message in a project’s own recorded thread of a shared room (FB-1805)', () => {
  it('is owed to that project alone, though the binding’s masterVoice names only the home, and the receiver is offered it', async () => {
    const answer = await chat.say(
      chat.bob,
      'Forge thì em thấy ổn, galewshot cũng chạy lại rồi anh.',
      threadB,
    );
    expect(await voicedOf(answer)).toEqual([B]);
    const second = await chat.say(chat.bob, 'Thêm nữa: log sáng nay sạch rồi.', threadB);
    expect(await voicedOf(second)).toEqual([B]);
    await expect.poll(() => offered, { timeout: 20_000 }).toContain(B);
  });

  it('gives a thread of the room that is not B’s nothing to B', async () => {
    const top = await chat.say(chat.bob, 'Phiếu của mình bị mất trường ghi chú.');
    expect(await voicedOf(top)).toEqual([w.projectId]);
  });
});
