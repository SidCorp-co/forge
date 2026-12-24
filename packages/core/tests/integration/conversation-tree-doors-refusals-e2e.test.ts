/**
 * ISS-2137: the tree's write doors take the person the read doors print, and the way from a chat's own
 * message id to its transcript id is a door. Written, not run, by its builder (owner ruling: one integrator gates).
 *
 * @direct-test-of packages/core/src/conversations/tree-shared.ts
 * @direct-test-of packages/core/src/conversations/tree-routes.ts
 */

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { conversationMessages } from '../../src/db/schema-conversations.js';
import {
  call,
  code,
  detail,
  room,
  say,
  type TreeWorld,
  treeWorld,
} from '../helpers/conversation-tree-world.js';
import { closeWorld } from '../helpers/ecosystem-world.js';

let w: TreeWorld;
beforeAll(async () => {
  w = await treeWorld();
}, 120_000);
afterAll(closeWorld);

describe('ISS-2137', () => {
  it('a decision names its person by the key the decisions read prints, and the bare id still works', async () => {
    const m = await say(
      w.groupA,
      { userId: w.ownerId },
      'we ship the autumn sale on Friday, no later',
    );
    const body = (decidedBy: string, subject: string) => ({
      decidedBy,
      subject,
      statement: 'The autumn sale ships on Friday at the latest',
      evidence: [m],
    });
    const printed = await call(
      w.ownerTok,
      'POST',
      room(w.groupA, '/decisions'),
      body(`user:${w.ownerId}`, 'Autumn sale ship day'),
    );
    expect(printed.status, detail(printed)).toBe(201);
    const read = await call(w.ownerTok, 'GET', room(w.groupA, '/decisions'));
    const [d] = read.body.decisions as { decidedBy: string }[];
    const echoed = await call(
      w.ownerTok,
      'POST',
      room(w.groupA, '/decisions'),
      body(d?.decidedBy ?? '', 'Autumn sale ship day'),
    );
    expect(echoed.status, detail(echoed)).toBe(200);
    const stranger = await call(
      w.ownerTok,
      'POST',
      room(w.groupA, '/decisions'),
      body(`user:${randomUUID()}`, 'Another subject here'),
    );
    expect([stranger.status, code(stranger)]).toEqual([422, 'TREE_PERSON_UNKNOWN']);
    expect(detail(stranger)).toContain(`user:${w.ownerId}`);
  });

  it('a chat message id resolves to its transcript id, and an unknown one is refused by name', async () => {
    const m = await say(w.groupA, { userId: w.ownerId }, 'a message with a chat id');
    await db
      .update(conversationMessages)
      .set({ externalId: 'RDJAkAgNzqJNttd8b' })
      .where(eq(conversationMessages.id, m));
    const hit = await call(
      w.ownerTok,
      'GET',
      `${room(w.groupA, '/message')}?externalId=RDJAkAgNzqJNttd8b`,
    );
    expect(hit.status, detail(hit)).toBe(200);
    expect((hit.body.messages as { id: string }[]).map((x) => x.id)).toEqual([m]);
    const miss = await call(w.ownerTok, 'GET', `${room(w.groupA, '/message')}?externalId=nope`);
    expect([miss.status, code(miss)]).toEqual([404, 'TREE_MESSAGE_UNKNOWN']);
    const bare = await call(w.ownerTok, 'GET', room(w.groupA, '/message'));
    expect(bare.status).toBe(422);
  });
});
