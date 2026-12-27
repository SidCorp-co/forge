// @direct-test-of packages/core/src/conversations/tree-root.ts
// @direct-test-of packages/core/src/conversations/tree-shared.ts
// @direct-test-of packages/core/src/conversations/tree-service.ts
// @direct-test-of packages/core/src/conversations/tree-read.ts
// @direct-test-of packages/core/src/conversations/receiver-reads.ts

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { receiverStateOf } from '../../src/conversations/receiver-reads.js';
import { db } from '../../src/db/client.js';
import { conversationDecisions, conversationNodes } from '../../src/db/schema-conversation-tree.js';
import { conversationParticipants, conversations } from '../../src/db/schema-conversations.js';
import { runMigrationStatements } from '../helpers/channel-tree-migration.js';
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

describe('one issue or commit holds one open root across the threads of a room (D4)', () => {
  let root: string;
  let loose: string;
  const update = (message: string, node: string, fields: Record<string, string>) => ({
    message,
    acts: [{ act: 'update', node, fields }],
  });
  const line = () => say(t2, { userId: w.ownerId }, 'ISS-538 once more');

  it('refuses a second root on the issue another thread holds, naming it (TREE_ROOT_SUBJECT_HELD)', async () => {
    const m4 = await say(t1, { userId: w.ownerId }, 'ISS-538 again');
    const a = await call(w.ownerTok, 'POST', room(t1, '/place'), open(m4, { issue: 'ISS-538' }));
    expect(a.status, detail(a)).toBe(201);
    root = String(nodeOf(a).id);
    const b = await call(
      w.ownerTok,
      'POST',
      room(t2, '/place'),
      open(await line(), { issue: 'iss-538' }),
    );
    expect([b.status, code(b)]).toEqual([409, 'TREE_ROOT_SUBJECT_HELD']);
    expect(detail(b)).toContain(root);
  });

  it('refuses a root updated to carry it, and takes the same point attached under the root', async () => {
    const free = await call(w.ownerTok, 'POST', room(t2, '/place'), open(await line()));
    loose = String(nodeOf(free).id);
    const taken = await call(
      w.ownerTok,
      'POST',
      room(t2, '/place'),
      update(await line(), loose, { issue: 'ISS-538' }),
    );
    expect([taken.status, code(taken)]).toEqual([409, 'TREE_ROOT_SUBJECT_HELD']);
    const under = await call(w.ownerTok, 'POST', room(t2, '/place'), {
      message: await line(),
      acts: [
        {
          act: 'attach',
          node: root,
          kind: 'fact',
          statement: 'Another account of that case',
          fields: { issue: 'ISS-538' },
        },
      ],
    });
    expect(under.status, detail(under)).toBe(201);
    const detached = await call(w.ownerTok, 'POST', room(t2, '/place'), {
      message: await line(),
      acts: [{ act: 'reparent', node: nodeOf(under).id, parent: null }],
    });
    expect([detached.status, code(detached)]).toEqual([409, 'TREE_ROOT_SUBJECT_HELD']);
  });

  it('holds a commit the same way, and lets the holding root change its other fields', async () => {
    const held = await call(
      w.ownerTok,
      'POST',
      room(t1, '/place'),
      update(await say(t1, { userId: w.ownerId }, 'the landing'), root, {
        commit: 'ABC1234',
        site: 'x',
      }),
    );
    expect(held.status, detail(held)).toBeLessThan(300);
    const second = await call(
      w.ownerTok,
      'POST',
      room(t2, '/place'),
      open(await line(), { commit: 'abc1234' }),
    );
    expect([second.status, code(second)]).toEqual([409, 'TREE_ROOT_SUBJECT_HELD']);
  });

  it('takes the issue again once its root is closed', async () => {
    const closed = await call(w.ownerTok, 'POST', room(t1, '/place'), {
      message: await say(t1, { userId: w.ownerId }, 'done'),
      acts: [{ act: 'close', node: root, state: 'closed' }],
    });
    expect(closed.status, detail(closed)).toBeLessThan(300);
    const next = await call(
      w.ownerTok,
      'POST',
      room(t2, '/place'),
      open(await line(), { issue: 'ISS-538' }),
    );
    expect(next.status, detail(next)).toBe(201);
  });
});

describe('the roots already split are gathered under the oldest (0821)', () => {
  it('leaves one open root per issue across the threads of a room', async () => {
    const born = await say(t1, { userId: w.ownerId }, 'split long ago');
    const rows = await db
      .insert(conversationNodes)
      .values(
        [t1, t2, t2, elsewhere].map((conversationId, i) => ({
          conversationId,
          projectId: w.project,
          kind: 'fact' as const,
          statement: `split root ${i}`,
          fields: { issue: 'ISS-9' },
          visibility: 'group' as const,
          bornMessageId: born,
          createdAt: new Date(Date.UTC(2026, 0, 2, 0, 0, i)),
        })),
      )
      .returning({ id: conversationNodes.id });
    const [first, second, third, stranger] = rows.map((r) => r.id);
    expect(await runMigrationStatements(db, 'WITH roots')).toBe(2);
    const parents = new Map(
      (await db.select().from(conversationNodes)).map((n) => [n.id, n.parentId]),
    );
    expect([first, second, third, stranger].map((id) => parents.get(String(id)))).toEqual([
      null,
      first,
      first,
      null,
    ]);
  });
});

describe('a read of points says when it stopped short', () => {
  it('pages with `after` and answers `capped`', async () => {
    const [born] = await db.select().from(conversationNodes).limit(1);
    if (!born) throw new Error('no point');
    const big = await thread(`big-${chat}`, 'tA', w.project);
    await db.insert(conversationNodes).values(
      Array.from({ length: 101 }, (_, i) => ({
        conversationId: big,
        projectId: w.project,
        kind: 'fact' as const,
        statement: `point number ${i}`,
        visibility: 'group' as const,
        bornMessageId: born.bornMessageId,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
      })),
    );
    const first = await call(w.ownerTok, 'GET', room(big, '/nodes'));
    expect([first.body.capped, (first.body.nodes as unknown[]).length]).toEqual([true, 100]);
    const rest = await call(w.ownerTok, 'GET', `${room(big, '/nodes')}?after=${first.body.next}`);
    expect([rest.body.capped, rest.body.next]).toEqual([false, null]);
    expect((rest.body.nodes as { statement: string }[]).map((n) => n.statement)).toEqual([
      'point number 100',
    ]);
  });
});

describe('the receiver reads the newest of a thread past one page (ISS-2288)', () => {
  it('hands the newest points and decisions of 130, and says how many older ones are left out', async () => {
    const long = await thread(`long-${chat}`, 'tA', w.project);
    const born = await say(long, { userId: w.ownerId }, 'a long thread begins');
    const at = (i: number) => new Date(Date.UTC(2026, 1, 1, 0, 0, i));
    const many = Array.from({ length: 130 }, (_, i) => i);
    await db.insert(conversationNodes).values(
      many.map((i) => ({
        conversationId: long,
        projectId: w.project,
        kind: 'wait' as const,
        statement: `long point ${i}`,
        visibility: 'group' as const,
        bornMessageId: born,
        createdAt: at(i),
        lastTouchedAt: at(i),
      })),
    );
    await db.insert(conversationDecisions).values(
      many.map((i) => ({
        conversationId: long,
        projectId: w.project,
        scopeKey: 'project',
        subject: `long subject ${i}`,
        subjectKey: `long subject ${i}`,
        statement: `long ruling ${i}`,
        decidedByKey: `user:${w.ownerId}`,
        decidedByUserId: w.ownerId,
        evidence: [born],
        sourceMessageId: born,
        saidAt: at(i),
        visibility: 'group' as const,
        createdAt: at(i),
      })),
    );
    const state = await receiverStateOf(long);
    expect(state.points.map((p) => p.statement)).toContain('long point 129');
    expect(state.decisions[0]?.decided).toBe('long ruling 129');
    expect(state.leftOut?.points).toBe(90);
    expect(state.leftOut?.decisions).toBeGreaterThanOrEqual(90);
  });
});
