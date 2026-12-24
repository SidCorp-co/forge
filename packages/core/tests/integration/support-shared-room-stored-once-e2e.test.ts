/**
 * ISS-2109 D5: a chat room two projects' bindings share is stored once. Both bindings' records of a
 * thread are one conversation (widened to name both projects), a message both receive is one row,
 * and replaying the same window writes nothing. Written, not run, by its builder (owner ruling: one
 * integrator gates). Red on the old code: the second project got `<venue> <projectId>`, a second
 * conversation, and a second copy of every message.
 *
 * @direct-test-of packages/core/src/support/thread.ts
 * @direct-test-of packages/core/src/conversations/store.ts
 * @direct-test-of packages/core/src/support/inbound.ts
 */

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendMessagesInOnce, derivedScope } from '../../src/conversations/index.js';
import { db } from '../../src/db/client.js';
import { conversationMessages, conversations } from '../../src/db/schema-conversations.js';
import type { RoomRow } from '../../src/support/store.js';
import { threadConversationOf } from '../../src/support/thread.js';
import { closeWorld } from '../helpers/ecosystem-world.js';
import { type TreeWorld, treeWorld } from '../helpers/conversation-tree-world.js';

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

  it('a project that already holds its own qualified record keeps it, so its thread does not split', async () => {
    const rid = `rid-${randomUUID()}`;
    const venue = `chat.test ${rid} top`;
    await db.insert(conversations).values({ adapter: 'rocketchat', externalId: venue, shape: 'group' });
    const qualifiedVenue = `${venue} ${w.otherProject}`;
    const [own] = await db
      .insert(conversations)
      .values({ adapter: 'rocketchat', externalId: qualifiedVenue, shape: 'group' })
      .returning({ id: conversations.id });
    const got = await threadConversationOf(roomOf(rid, w.otherProject), 'chat.test', 'top');
    expect(got.id).toBe(own?.id);
  });
});
