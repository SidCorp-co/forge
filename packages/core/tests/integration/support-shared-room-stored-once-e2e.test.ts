/**
 * @direct-test-of packages/core/src/support/thread.ts
 * @direct-test-of packages/core/src/conversations/store.ts
 * @direct-test-of packages/core/src/support/inbound.ts
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { TREE_NODE_KINDS } from '@forge/contracts/conversation-tree';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendMessagesInOnce, derivedScope } from '../../src/conversations/index.js';
import { db } from '../../src/db/client.js';
import { conversationNodes } from '../../src/db/schema-conversation-tree.js';
import { conversationMessages, conversations } from '../../src/db/schema-conversations.js';
import type { RoomRow } from '../../src/support/store.js';
import { threadConversationOf } from '../../src/support/thread.js';
import { type TreeWorld, treeWorld } from '../helpers/conversation-tree-world.js';
import { closeWorld } from '../helpers/ecosystem-world.js';

let w: TreeWorld;
beforeAll(async () => {
  w = await treeWorld();
}, 120_000);
afterAll(closeWorld);

const roomOf = (rid: string, projectId: string) => ({ rid, projectId }) as RoomRow;
const messagesOf = (id: string) =>
  db.select().from(conversationMessages).where(eq(conversationMessages.conversationId, id));
const keep = (conversationId: string, externalId: string) =>
  db.transaction((tx) =>
    appendMessagesInOnce(tx, {
      conversationId,
      messages: [{ role: 'user', content: 'RustDesk will not start', externalId, authorKey: 'u1' }],
    }),
  );

const merge = () => {
  const file = readFileSync(
    new URL(
      '../../drizzle/migrations/0834_a_chat_thread_two_projects_share_is_one_conversation.sql',
      import.meta.url,
    ),
    'utf8',
  );
  return db.transaction(async (tx) => {
    for (const statement of file.split('--> statement-breakpoint')) {
      await tx.execute(sql.raw(statement));
    }
  });
};

describe('ISS-2109 D5: a shared room is stored once', () => {
  it('two projects of one chat thread are one conversation naming both, and a message is one row', async () => {
    const rid = `rid-${randomUUID()}`;
    const first = await threadConversationOf(roomOf(rid, w.project), 'chat.test', 'top');
    const second = await threadConversationOf(roomOf(rid, w.otherProject), 'chat.test', 'top');
    expect(second.id).toBe(first.id);
    expect(await derivedScope(first.id)).toEqual([w.project, w.otherProject].sort());

    const a = await keep(first.id, 'rc-msg-1');
    const b = await keep(second.id, 'rc-msg-1');
    expect([a.length, b.length]).toEqual([1, 0]);
    expect(await messagesOf(first.id)).toHaveLength(1);
  });

  it('replaying the same window changes nothing: a transport id is taken once, a new one is added', async () => {
    const rid = `rid-${randomUUID()}`;
    const c = await threadConversationOf(roomOf(rid, w.project), 'chat.test', 'top');
    for (const pass of [1, 2, 3]) {
      const written = await keep(c.id, 'rc-msg-replay');
      expect(written.length, `pass ${pass}`).toBe(pass === 1 ? 1 : 0);
    }
    expect((await keep(c.id, 'rc-msg-replay-2')).length).toBe(1);
    expect(await messagesOf(c.id)).toHaveLength(2);
  });

  it('a project with a per-project record from before still writes to the venue conversation (ISS-2109 c4)', async () => {
    const rid = `rid-${randomUUID()}`;
    const venue = `chat.test ${rid} top`;
    const [bare] = await db
      .insert(conversations)
      .values({ adapter: 'rocketchat', externalId: venue, shape: 'group' })
      .returning({ id: conversations.id });
    await db.insert(conversations).values({
      adapter: 'rocketchat',
      externalId: `${venue} ${w.otherProject}`,
      shape: 'group',
    });
    const got = await threadConversationOf(roomOf(rid, w.otherProject), 'chat.test', 'top');
    expect(got.id).toBe(bare?.id);
  });

  it('a per-project record from before is folded into the venue conversation, each message once (ISS-2109 c4)', async () => {
    const venue = `chat.test rid-${randomUUID()} top`;
    const [bare, own] = await db
      .insert(conversations)
      .values(
        [venue, `${venue} ${w.otherProject}`].map((externalId) => ({
          adapter: 'rocketchat' as const,
          externalId,
          shape: 'group' as const,
        })),
      )
      .returning({ id: conversations.id });
    const [b, o] = [bare?.id ?? '', own?.id ?? ''];
    await keep(b, 'rc-both');
    const [copy] = await keep(o, 'rc-both');
    await keep(o, 'rc-own-only');
    const [node] = await db
      .insert(conversationNodes)
      .values({
        conversationId: o,
        kind: TREE_NODE_KINDS[0],
        statement: 's',
        visibility: 'private',
        bornMessageId: copy?.id ?? '',
      })
      .returning({ id: conversationNodes.id });

    await merge();

    const kept = await messagesOf(b);
    expect(kept.map((m) => m.externalId).sort()).toEqual(['rc-both', 'rc-own-only']);
    expect(await db.select().from(conversations).where(eq(conversations.id, o))).toEqual([]);
    const [moved] = await db
      .select()
      .from(conversationNodes)
      .where(eq(conversationNodes.id, node?.id ?? ''));
    expect(moved?.conversationId).toBe(b);
    expect(moved?.bornMessageId).toBe(kept.find((m) => m.externalId === 'rc-both')?.id);
    const got = await threadConversationOf(
      roomOf(venue.split(' ')[1] ?? '', w.otherProject),
      'chat.test',
      'top',
    );
    expect(got.id).toBe(b);
  });

  it('two copies of one transport id with different texts stop the migration by name', async () => {
    const venue = `chat.test rid-${randomUUID()} top`;
    for (const [externalId, content] of [
      [venue, 'one text'],
      [`${venue} ${w.otherProject}`, 'another text'],
    ] as const) {
      const [c] = await db
        .insert(conversations)
        .values({ adapter: 'rocketchat', externalId, shape: 'group' })
        .returning({ id: conversations.id });
      await db
        .insert(conversationMessages)
        .values({ conversationId: c?.id ?? '', seq: 1, role: 'user', content, externalId: 'rc-x' });
    }
    await expect(merge()).rejects.toMatchObject({
      cause: { message: expect.stringContaining('rc-x is held with two texts') },
    });
  });
});
