/**
 * ISS-2040 (REQ-143 BC-4, BC-7, BC-8): the doors the receiving agent is taught to call over HTTP. A branch is
 * read by message or by any point of the room; a precedent lookup finds what people decided by kind, subject and
 * person and never hands a group room a private decision; archive v1 (closed + marker + one idle interval) leaves
 * the default read, is fetched on request, never touches a decision and never takes a point an ask waits on.
 *
 * @direct-test-of packages/core/src/conversations/tree-read.ts
 * @direct-test-of packages/core/src/conversations/tree-ledgers.ts
 * @direct-test-of packages/core/src/conversations/tree-routes.ts
 */

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { conversationNodes } from '../../src/db/schema-conversation-tree.js';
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

beforeAll(async () => {
  w = await treeWorld();
}, 120_000);

afterAll(closeWorld);

const DAY = 86_400_000;
const idleFor = (nodeId: string, days: number) =>
  db
    .update(conversationNodes)
    .set({ lastTouchedAt: new Date(Date.now() - days * DAY) })
    .where(eq(conversationNodes.id, nodeId));
const ids = (r: { body: { nodes?: unknown } }) =>
  (r.body.nodes as { id: string }[]).map((n) => n.id);

/** A point opened on a message of `conv`, with one detail attached on a second message. */
async function pointWithDetail(conv: string, statement: string) {
  const first = await say(conv, { userId: w.ownerId }, `first line about ${statement}`);
  const opened = await call(w.ownerTok, 'POST', room(conv, '/place'), {
    message: first,
    acts: [{ act: 'open', kind: 'question', statement, project: w.project }],
  });
  expect(opened.status, detail(opened)).toBe(201);
  const point = nodeOf(opened).id as string;
  const second = await say(conv, { userId: w.ownerId }, `second line about ${statement}`);
  const attached = await call(w.ownerTok, 'POST', room(conv, '/place'), {
    message: second,
    acts: [
      {
        act: 'attach',
        node: point,
        kind: 'fact',
        statement: `A detail that narrows ${statement}`,
      },
    ],
  });
  expect(attached.status, detail(attached)).toBe(201);
  return { first, second, point, detailId: nodeOf(attached).id as string };
}

describe('a branch is read by message or by point (BC-4)', () => {
  it('reads the main branch of a message and the branch of a point the agent chose to dig into', async () => {
    const a = await pointWithDetail(w.groupA, 'which carrier ships the March orders');
    const byMessage = await call(
      w.ownerTok,
      'GET',
      `${room(w.groupA, '/branch')}?message=${a.first}`,
    );
    expect(byMessage.status, detail(byMessage)).toBe(200);
    expect(byMessage.body).toMatchObject({ message: { id: a.first, placed: true } });
    expect((byMessage.body.path as { id: string }[]).map((n) => n.id)).toEqual([a.point]);
    expect((byMessage.body.details as { id: string }[]).map((n) => n.id)).toEqual([a.detailId]);

    // an earlier or a later branch: any point of the room, by its id, with no message
    const b = await pointWithDetail(w.groupA, 'what the invoice footer says');
    const byNode = await call(w.ownerTok, 'GET', `${room(w.groupA, '/branch')}?node=${b.point}`);
    expect(byNode.status, detail(byNode)).toBe(200);
    expect(byNode.body.message).toBeNull();
    expect((byNode.body.path as { id: string }[]).map((n) => n.id)).toEqual([b.point]);
  });

  it('refuses a point of another room by name, and a query naming both or neither', async () => {
    const other = await pointWithDetail(w.groupB, 'a point of the other room');
    const foreign = await call(
      w.ownerTok,
      'GET',
      `${room(w.groupA, '/branch')}?node=${other.point}`,
    );
    expect([foreign.status, code(foreign)]).toEqual([404, 'TREE_NODE_UNKNOWN']);
    const both = await call(
      w.ownerTok,
      'GET',
      `${room(w.groupA, '/branch')}?node=${other.point}&message=${other.first}`,
    );
    expect(both.status, detail(both)).toBe(400);
    const neither = await call(w.ownerTok, 'GET', room(w.groupA, '/branch'));
    expect(neither.status, detail(neither)).toBe(400);
  });
});

describe('archive v1: closed, marked and idle one interval (BC-8)', () => {
  it('refuses a marker on a point still open, by name', async () => {
    const a = await pointWithDetail(w.groupA, 'a point still being worked');
    const r = await call(w.ownerTok, 'POST', room(w.groupA, `/nodes/${a.point}/archive`), {
      marked: true,
    });
    expect([r.status, code(r)]).toEqual([409, 'TREE_ARCHIVE_NOT_CLOSED']);
  });

  it('leaves the default read only once closed, marked and idle a week, and fetches it on request', async () => {
    const a = await pointWithDetail(w.groupA, 'which carrier ships the April orders');
    const closeMsg = await say(w.groupA, { userId: w.ownerId }, 'settled, thanks');
    const closed = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: closeMsg,
      acts: [{ act: 'close', node: a.point, state: 'closed' }],
    });
    expect(closed.status, detail(closed)).toBe(201);
    const closedNodes = () => call(w.ownerTok, 'GET', `${room(w.groupA, '/nodes')}?state=closed`);
    const marked = await call(w.ownerTok, 'POST', room(w.groupA, `/nodes/${a.point}/archive`), {
      marked: true,
    });
    expect(marked.status, detail(marked)).toBe(200);
    expect(marked.body.archiveMarkedAt).not.toBeNull();
    // marked but not idle one interval: still in the default read
    expect(ids(await closedNodes())).toContain(a.point);
    // idle but never marked is not archived either (the second point below)

    await idleFor(a.point, 8);
    expect(ids(await closedNodes())).not.toContain(a.point);
    const only = await call(
      w.ownerTok,
      'GET',
      `${room(w.groupA, '/nodes')}?state=closed&archived=only`,
    );
    expect(ids(only)).toContain(a.point);
    const include = await call(
      w.ownerTok,
      'GET',
      `${room(w.groupA, '/nodes')}?state=closed&archived=include`,
    );
    expect(ids(include)).toContain(a.point);
    const fetched = (include.body.nodes as { id: string; archived: boolean }[]).find(
      (n) => n.id === a.point,
    );
    expect(fetched?.archived).toBe(true);

    // taking the marker off brings it back
    const unmarked = await call(w.ownerTok, 'POST', room(w.groupA, `/nodes/${a.point}/archive`), {
      marked: false,
    });
    expect(unmarked.body.archiveMarkedAt).toBeNull();
    expect(ids(await closedNodes())).toContain(a.point);
  });

  it('never archives a closed point that was not marked, however long it is idle', async () => {
    const a = await pointWithDetail(w.groupA, 'a closed point nobody marked');
    await db
      .update(conversationNodes)
      .set({ state: 'closed', closedAt: new Date() })
      .where(eq(conversationNodes.id, a.point));
    await idleFor(a.point, 60);
    const r = await call(w.ownerTok, 'GET', `${room(w.groupA, '/nodes')}?state=closed`);
    expect(ids(r)).toContain(a.point);
  });

  it('leaves archived details out of a branch, counted, and returns them with archived=include', async () => {
    const a = await pointWithDetail(w.groupA, 'a point whose detail was archived');
    await db
      .update(conversationNodes)
      .set({
        state: 'closed',
        archiveMarkedAt: new Date(),
        lastTouchedAt: new Date(Date.now() - 9 * DAY),
      })
      .where(eq(conversationNodes.id, a.detailId));
    const url = `${room(w.groupA, '/branch')}?message=${a.first}`;
    const left = await call(w.ownerTok, 'GET', url);
    expect(left.body.details).toEqual([]);
    expect(left.body.archivedLeftOut).toBe(1);
    const back = await call(w.ownerTok, 'GET', `${url}&archived=include`);
    expect((back.body.details as { id: string }[]).map((n) => n.id)).toEqual([a.detailId]);
    expect(back.body.archivedLeftOut).toBe(0);
  });

  it('never takes a point an ask still waits on, and frees it once the ask is settled', async () => {
    const a = await pointWithDetail(w.groupA, 'a point with a question outstanding');
    const ask = await call(w.ownerTok, 'POST', room(w.groupA, '/asks'), {
      person: w.ownerId,
      subject: 'Carrier for the May orders',
      statement: 'Which carrier should ship the May orders',
      node: a.point,
    });
    expect(ask.status, detail(ask)).toBe(201);
    // the point ended by hand while its ask is still outstanding
    await db
      .update(conversationNodes)
      .set({ state: 'closed', closedAt: new Date() })
      .where(eq(conversationNodes.id, a.point));
    const refused = await call(w.ownerTok, 'POST', room(w.groupA, `/nodes/${a.point}/archive`), {
      marked: true,
    });
    expect([refused.status, code(refused)]).toEqual([409, 'TREE_ARCHIVE_ASK_WAITING']);
    expect(detail(refused)).toContain(ask.body.id as string);
    const settled = await call(
      w.ownerTok,
      'POST',
      room(w.groupA, `/asks/${ask.body.id as string}/settle`),
      { state: 'withdrawn' },
    );
    expect(settled.status, detail(settled)).toBe(200);
    await db
      .update(conversationNodes)
      .set({ state: 'closed' })
      .where(eq(conversationNodes.id, a.point));
    const ok = await call(w.ownerTok, 'POST', room(w.groupA, `/nodes/${a.point}/archive`), {
      marked: true,
    });
    expect(ok.status, detail(ok)).toBe(200);
  });

  it('keeps a decision effective and found after the point it stood on is archived', async () => {
    const a = await pointWithDetail(w.groupA, 'which logo the March flyer carries');
    const said = await say(w.groupA, { userId: w.ownerId }, 'the green logo, final');
    const decided = await call(w.ownerTok, 'POST', room(w.groupA, '/decisions'), {
      decidedBy: w.ownerId,
      subject: 'Logo for the March flyer',
      kind: 'brand asset choice',
      statement: 'The March flyer carries the green logo',
      evidence: [said],
      node: a.point,
    });
    expect(decided.status, detail(decided)).toBe(201);
    await db
      .update(conversationNodes)
      .set({
        state: 'closed',
        closedAt: new Date(),
        archiveMarkedAt: new Date(),
        lastTouchedAt: new Date(Date.now() - 30 * DAY),
      })
      .where(eq(conversationNodes.id, a.point));
    const nodes = await call(w.ownerTok, 'GET', `${room(w.groupA, '/nodes')}?state=closed`);
    expect(ids(nodes)).not.toContain(a.point);
    const standing = await call(w.ownerTok, 'GET', room(w.groupA, '/decisions'));
    expect(detail(standing)).toContain('green logo');
    const found = await call(
      w.ownerTok,
      'GET',
      `${room(w.groupA, '/precedents')}?kind=${encodeURIComponent('brand asset choice')}`,
    );
    expect(detail(found)).toContain('green logo');
  });
});

describe('a precedent lookup before a question (BC-7)', () => {
  let layout = '';
  beforeAll(async () => {
    const said = await say(w.groupB, { userId: w.ownerId }, 'keep the old layout for the sale');
    const r = await call(w.ownerTok, 'POST', room(w.groupB, '/decisions'), {
      decidedBy: w.ownerId,
      subject: 'Checkout layout for the autumn sale',
      kind: 'layout approval',
      statement: 'Keep the old checkout layout during the autumn sale',
      conditions: 'only while the sale runs',
      evidence: [said],
    });
    expect(r.status, detail(r)).toBe(201);
    layout = r.body.id as string;
  });

  it('finds the decision by its kind of choice, however the case is worded', async () => {
    const r = await call(
      w.ownerTok,
      'GET',
      `${room(w.groupB, '/precedents')}?kind=${encodeURIComponent('Layout  approval.')}&person=${w.ownerId}`,
    );
    expect(r.status, detail(r)).toBe(200);
    const hit = (r.body.precedents as { id: string; matchedOn: string[]; conditions: string }[])[0];
    expect(hit?.id).toBe(layout);
    expect(hit?.matchedOn).toEqual(['kind', 'person']);
    expect(hit?.conditions).toBe('only while the sale runs');
    expect(r.body.alsoRead).toMatch(/precedent-/);
  });

  it('finds it by the words of the case, from another room of the same project', async () => {
    const r = await call(
      w.ownerTok,
      'GET',
      `${room(w.groupA, '/precedents')}?subject=${encodeURIComponent('checkout layout for the winter sale')}`,
    );
    expect((r.body.precedents as { id: string; matchedOn: string[] }[])[0]).toMatchObject({
      id: layout,
      matchedOn: ['subject'],
    });
  });

  it('answers an empty list for a case no decision bears on, and for a person who decided nothing', async () => {
    const none = await call(
      w.ownerTok,
      'GET',
      `${room(w.groupB, '/precedents')}?kind=${encodeURIComponent('refund under fifty')}`,
    );
    expect(none.body.precedents).toEqual([]);
    const other = await call(
      w.memberTok,
      'GET',
      `${room(w.groupA, '/precedents')}?person=${w.memberId}`,
    );
    expect(other.body.precedents).toEqual([]);
  });

  it('refuses a lookup naming nothing, and a person or project the room does not hold, by name', async () => {
    const nothing = await call(w.ownerTok, 'GET', room(w.groupB, '/precedents'));
    expect(nothing.status, detail(nothing)).toBe(400);
    const stranger = await call(
      w.ownerTok,
      'GET',
      `${room(w.groupB, '/precedents')}?person=00000000-0000-4000-8000-000000000000&kind=layout`,
    );
    expect([stranger.status, code(stranger)]).toEqual([422, 'TREE_PERSON_UNKNOWN']);
    const foreignProject = await call(
      w.ownerTok,
      'GET',
      `${room(w.groupB, '/precedents')}?project=${w.otherProject}&kind=layout`,
    );
    expect([foreignProject.status, code(foreignProject)]).toEqual([422, 'TREE_PROJECT_INVALID']);
  });

  it('never hands a group room a decision born in a one-to-one room', async () => {
    const said = await say(w.dm, { userId: w.ownerId }, 'privately: pick the quiet carrier');
    const r = await call(w.ownerTok, 'POST', room(w.dm, '/decisions'), {
      decidedBy: w.ownerId,
      subject: 'Carrier for the quiet account',
      kind: 'carrier choice',
      statement: 'Use the quiet carrier for that account',
      evidence: [said],
    });
    expect(r.status, detail(r)).toBe(201);
    const inGroup = await call(
      w.ownerTok,
      'GET',
      `${room(w.groupB, '/precedents')}?kind=${encodeURIComponent('carrier choice')}`,
    );
    expect(inGroup.body.precedents).toEqual([]);
    const inDm = await call(
      w.ownerTok,
      'GET',
      `${room(w.dm, '/precedents')}?kind=${encodeURIComponent('carrier choice')}`,
    );
    expect((inDm.body.precedents as unknown[]).length).toBe(1);
  });
});
