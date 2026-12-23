// @direct-test-of packages/core/src/conversations/tree-shared.ts
// @direct-test-of packages/core/src/conversations/tree-service.ts
// @direct-test-of packages/core/src/conversations/tree-read.ts
// @direct-test-of packages/core/src/conversations/receiver-reads.ts

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { receiverStateOf } from '../../src/conversations/receiver-reads.js';
import { db } from '../../src/db/client.js';
import { conversationParticipants, conversations } from '../../src/db/schema-conversations.js';
import {
  call,
  code,
  detail,
  nodeOf,
  room,
  say,
  type TreeWorld,
  treeWorld,
} from '../helpers/conversation-tree-world.js';
import { closeWorld } from '../helpers/ecosystem-world.js';

let w: TreeWorld;
const server = `srv-${randomUUID().slice(0, 8)}`;
const chat = `room-${randomUUID().slice(0, 8)}`;
let t1: string;
let t2: string;
let elsewhere: string;
let m1: string;
let m2: string;
let m3: string;

async function thread(rid: string, name: string, project: string): Promise<string> {
  const [row] = await db
    .insert(conversations)
    .values({ adapter: 'rocketchat', externalId: `${server} ${rid} ${name}`, shape: 'group' })
    .returning({ id: conversations.id });
  if (!row) throw new Error('no thread');
  await db.insert(conversationParticipants).values({
    conversationId: row.id,
    kind: 'handle',
    userId: w.memberId,
    projectId: project,
    label: 'agent',
  });
  await db
    .insert(conversationParticipants)
    .values({ conversationId: row.id, kind: 'person', userId: w.ownerId, label: 'Owner' });
  return row.id;
}

beforeAll(async () => {
  w = await treeWorld();
  t1 = await thread(chat, 'tA', w.project);
  t2 = await thread(chat, 'tB', w.project);
  elsewhere = await thread(`other-${chat}`, 'tA', w.project);
  m1 = await say(t1, { userId: w.ownerId }, 'first thread, the first line');
  m2 = await say(t2, { userId: w.ownerId }, 'second thread, the first line');
  m3 = await say(elsewhere, { userId: w.ownerId }, 'another room entirely');
}, 120_000);

afterAll(closeWorld);

const open = (message: string, fields: Record<string, string> = {}) => ({
  message,
  acts: [
    {
      act: 'open',
      kind: 'question',
      statement: 'A point of this case, in the agent own words',
      fields,
    },
  ],
});

describe('one case may span the threads of a chat room (D3)', () => {
  let root: string;
  it('attaches a point of one thread under a point of another thread of the same room', async () => {
    const first = await call(w.ownerTok, 'POST', room(t1, '/place'), {
      ...open(m1, { site: 'rustdesk' }),
      revision: 3,
    });
    expect(first.status, detail(first)).toBe(201);
    root = String(nodeOf(first).id);
    const second = await call(w.ownerTok, 'POST', room(t2, '/place'), {
      message: m2,
      acts: [
        {
          act: 'attach',
          node: root,
          kind: 'fact',
          statement: 'The same case, told again in another thread',
        },
      ],
    });
    expect(second.status, detail(second)).toBe(201);
    expect(nodeOf(second).parent).toBe(root);
    expect(nodeOf(second).conversation).toBe(t2);
  });

  it('refuses a point of a thread of another chat room', async () => {
    const r = await call(w.ownerTok, 'POST', room(elsewhere, '/place'), {
      message: m3,
      acts: [{ act: 'attach', node: root, kind: 'fact', statement: 'A point of a stranger room' }],
    });
    expect([r.status, code(r)]).toEqual([404, 'TREE_NODE_UNKNOWN']);
  });

  it('lists the other threads points only where asked with across=room', async () => {
    const own = await call(w.ownerTok, 'GET', `${room(t2, '/nodes')}?state=open`);
    expect((own.body.nodes as { id: string }[]).map((n) => n.id)).not.toContain(root);
    const across = await call(w.ownerTok, 'GET', `${room(t2, '/nodes')}?state=open&across=room`);
    expect((across.body.nodes as { id: string }[]).map((n) => n.id)).toContain(root);
    const state = await receiverStateOf(t2);
    expect(state.otherThreads.map((p) => p.node)).toContain(root);
  });
});

describe('a second root for one issue is shown, never refused (D4)', () => {
  it('answers a second root carrying the same issue with the root that holds it, which reparent joins', async () => {
    const m4 = await say(t1, { userId: w.ownerId }, 'ISS-538 again');
    const m5 = await say(t2, { userId: w.ownerId }, 'ISS-538 once more');
    const a = await call(w.ownerTok, 'POST', room(t1, '/place'), open(m4, { issue: 'ISS-538' }));
    expect(a.status, detail(a)).toBe(201);
    expect(a.body.sameSubject).toBeUndefined();
    const b = await call(w.ownerTok, 'POST', room(t2, '/place'), open(m5, { issue: 'iss-538' }));
    expect(b.status, detail(b)).toBe(201);
    const same = b.body.sameSubject as { node: string; alsoOn: string[]; hint: string }[];
    expect(same).toHaveLength(1);
    expect(same[0]?.alsoOn).toEqual([String(nodeOf(a).id)]);
    expect(same[0]?.hint).toContain('reparent');
    expect((await receiverStateOf(t2)).sameSubject[0]?.nodes.sort()).toEqual(
      [String(nodeOf(a).id), String(nodeOf(b).id)].sort(),
    );
    const m6 = await say(t2, { userId: w.ownerId }, 'ISS-538 is one case');
    const join = await call(w.ownerTok, 'POST', room(t2, '/place'), {
      message: m6,
      acts: [{ act: 'reparent', node: nodeOf(b).id, parent: nodeOf(a).id }],
    });
    expect(join.status, detail(join)).toBeLessThan(300);
    expect((await receiverStateOf(t2)).sameSubject).toEqual([]);
  });
});
