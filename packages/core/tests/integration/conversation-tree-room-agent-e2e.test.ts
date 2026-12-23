/**
 * ISS-2116: a room agent writes as its organization's room-agent account (ISS-1993), the person it answers kept
 * as the token's `on_behalf_of`. The one-to-one room's door asks whether that person is in the room, so the agent
 * reads and writes the tree of the chat it answers, and a chat the person is not in stays refused by name.
 *
 * @direct-test-of packages/core/src/conversations/access.ts
 * @direct-test-of packages/core/src/conversations/tree-routes.ts
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentAccountOf } from '../../src/credentials/org-agent-account.js';
import { mintPat } from '../../src/credentials/pat.js';
import { PAT_GRANT_EPOCH } from '../../src/credentials/pat-permissions.js';
import { db } from '../../src/db/client.js';
import { conversationParticipants, conversations } from '../../src/db/schema-conversations.js';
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
let agentTok: string;
let strangerDm: string;

beforeAll(async () => {
  w = await treeWorld();
  const account = await agentAccountOf(w.project, 'room-agent');
  agentTok = (
    await mintPat({
      userId: account,
      name: 'room-agent-turn',
      scopes: ['read', 'write'],
      permissions: ['*'],
      grantEpoch: PAT_GRANT_EPOCH,
      projectIds: [w.project],
      onBehalfOf: w.ownerId,
    })
  ).plaintext;
  const [row] = await db
    .insert(conversations)
    .values({ adapter: 'rocketchat', externalId: `rc-${randomUUID()}`, shape: 'direct' })
    .returning({ id: conversations.id });
  if (!row) throw new Error('no room');
  strangerDm = row.id;
  await db.insert(conversationParticipants).values([
    {
      conversationId: strangerDm,
      kind: 'handle',
      userId: account,
      projectId: w.project,
      label: 'agent',
    },
    { conversationId: strangerDm, kind: 'person', userId: w.memberId, label: 'Member' },
  ]);
}, 120_000);

afterAll(closeWorld);

describe('a room agent in a one-to-one chat (ISS-2116)', () => {
  it('reads the tree of the chat of the person it answers', async () => {
    const r = await call(agentTok, 'GET', room(w.dm, '/nodes'));
    expect(r.status, detail(r)).toBe(200);
  });

  it('places into the tree of that chat', async () => {
    const m = await say(w.dm, { userId: w.ownerId }, 'where is my order 9917 right now');
    const r = await call(agentTok, 'POST', room(w.dm, '/place'), {
      message: m,
      acts: [{ act: 'open', kind: 'question', statement: 'The person asks where an order is' }],
    });
    expect(r.status, detail(r)).toBe(201);
  });

  it('is refused by name on a one-to-one chat the person it answers is not in', async () => {
    const r = await call(agentTok, 'GET', room(strangerDm, '/nodes'));
    expect(r.status, detail(r)).toBe(403);
    expect(JSON.stringify(r.body)).toContain('one-to-one room');
    const w2 = await call(agentTok, 'POST', room(strangerDm, '/place'), {
      message: randomUUID(),
      acts: [{ act: 'open', kind: 'question', statement: 'The person asks where an order is' }],
    });
    expect(w2.status, detail(w2)).toBe(403);
    expect(code(r)).toBe('FORBIDDEN');
  });
});
