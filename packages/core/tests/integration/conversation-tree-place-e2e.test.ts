/**
 * ISS-2039 (REQ-143 BC-2, BC-3): the placement ledger over HTTP on a throwaway Postgres. A message is placed as
 * the agent's own wording with its transcript id and none of its text; the same (room, message, revision) is one
 * node; points move, close and refuse by name.
 *
 * @direct-test-of packages/core/src/conversations/tree-service.ts
 * @direct-test-of packages/core/src/conversations/tree-rules.ts
 * @direct-test-of packages/core/src/conversations/tree-shared.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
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
import { closeWorld, type Doc } from '../helpers/ecosystem-world.js';

let w: TreeWorld;

beforeAll(async () => {
  w = await treeWorld();
}, 120_000);

afterAll(closeWorld);

describe('placing a message (BC-2)', () => {
  it("opens a point as the agent's own wording, with the message id and none of its text", async () => {
    const said = 'tui muốn hoàn tiền đơn 4471 trị giá 1.250.000 đ vì giao trễ';
    const m = await say(w.groupA, { userId: w.ownerId }, said);
    const r = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: m,
      acts: [
        {
          act: 'open',
          kind: 'question',
          statement: 'The customer asks for a refund because the delivery came late',
          fields: { order: '4471', amount: 1250000 },
        },
      ],
    });
    expect(r.status, detail(r)).toBe(201);
    const node = (r.body.placed as Doc[])[0]?.node as Doc;
    expect(node).toMatchObject({
      kind: 'question',
      state: 'open',
      bornMessage: m,
      visibility: 'group',
      fields: { order: '4471', amount: 1250000 },
      project: w.project,
    });
    expect(JSON.stringify(node)).not.toContain('hoàn tiền');
    const rows = (await db.execute(
      sql`SELECT statement, fields::text AS f FROM conversation_nodes WHERE born_message_id = ${m}`,
    )) as unknown as { statement: string; f: string }[];
    expect(rows).toHaveLength(1);
    expect(`${rows[0]?.statement}${rows[0]?.f}`).not.toContain(said);
  });

  it('refuses a statement that is the message, case and spacing aside, and writes nothing', async () => {
    const m = await say(w.groupA, { userId: w.ownerId }, 'Please refund order 4471 today');
    const r = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: m,
      acts: [{ act: 'open', kind: 'question', statement: 'please  REFUND order 4471, today!' }],
    });
    expect([r.status, code(r)]).toEqual([422, 'TREE_STATEMENT_COPIES_MESSAGE']);
    const [n] = (await db.execute(
      sql`SELECT count(*)::int AS n FROM conversation_nodes WHERE born_message_id = ${m}`,
    )) as unknown as { n: number }[];
    expect(n?.n).toBe(0);
  });

  it('refuses a statement that holds the whole message, and a field that is the whole message', async () => {
    const m = await say(w.groupA, { userId: w.ownerId }, 'Refund order 4471 today');
    const holds = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: m,
      acts: [
        { act: 'open', kind: 'fact', statement: 'He wrote: Refund order 4471 today, in full' },
      ],
    });
    expect(code(holds)).toBe('TREE_STATEMENT_COPIES_MESSAGE');
    const field = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: m,
      acts: [
        {
          act: 'open',
          kind: 'fact',
          statement: 'A refund of the order is wanted today',
          fields: { said: 'refund order 4471 today' },
        },
      ],
    });
    expect([field.status, code(field)]).toEqual([422, 'TREE_FIELD_IS_TEXT']);
    expect(detail(field)).toContain('/acts/0/fields/said');
  });

  it('lets a short message be placed by a statement that says more than the word', async () => {
    const m = await say(w.groupA, { userId: w.ownerId }, 'ok');
    const r = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: m,
      acts: [{ act: 'open', kind: 'fact', statement: 'They acknowledged the plan with ok' }],
    });
    expect(r.status, detail(r)).toBe(201);
  });

  it("refuses a message that is no inbound message of the room, or the agent's own reply", async () => {
    const stranger = await say(w.groupB, { userId: w.ownerId }, 'a message in another room');
    const asReply = await say(
      w.groupA,
      { userId: w.ownerId },
      'an answer from the agent',
      'assistant',
    );
    for (const id of [randomUUID(), stranger, asReply]) {
      const r = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
        message: id,
        acts: [{ act: 'open', kind: 'fact', statement: 'Something understood by the agent' }],
      });
      expect([r.status, code(r)]).toEqual([404, 'TREE_MESSAGE_UNKNOWN']);
    }
  });
});

describe('one node per (room, message, revision) (BC-3)', () => {
  it('answers the same nodes the second time, and a different body at that revision is refused by name', async () => {
    const m = await say(w.groupA, { userId: w.ownerId }, 'approved');
    const body = {
      message: m,
      revision: 1,
      acts: [
        { act: 'open', kind: 'decision', statement: 'The owner approved the proposed refund' },
      ],
    };
    const first = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), body);
    const again = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), body);
    expect([first.status, first.body.already]).toEqual([201, false]);
    expect([again.status, again.body.already]).toEqual([200, true]);
    expect(nodeOf(again).id).toBe(nodeOf(first).id);
    const [n] = (await db.execute(
      sql`SELECT count(*)::int AS n FROM conversation_nodes WHERE born_message_id = ${m}`,
    )) as unknown as { n: number }[];
    expect(n?.n).toBe(1);

    const other = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      ...body,
      acts: [{ act: 'open', kind: 'fact', statement: 'Another reading of the same message' }],
    });
    expect([other.status, code(other)]).toEqual([409, 'TREE_PLACEMENT_REVISION_TAKEN']);
    expect(detail(other)).toContain('revision 2');
    const revised = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      ...body,
      revision: 2,
      acts: [{ act: 'open', kind: 'fact', statement: 'Another reading of the same message' }],
    });
    expect(revised.status).toBe(201);
  });

  it('is one node under two parallel calls', async () => {
    const m = await say(w.groupA, { userId: w.ownerId }, 'sure, go ahead');
    const body = {
      message: m,
      acts: [{ act: 'open', kind: 'fact', statement: 'They told the agent to go ahead' }],
    };
    const both = await Promise.all([
      call(w.ownerTok, 'POST', room(w.groupA, '/place'), body),
      call(w.ownerTok, 'POST', room(w.groupA, '/place'), body),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    const [n] = (await db.execute(
      sql`SELECT count(*)::int AS n FROM conversation_nodes WHERE born_message_id = ${m}`,
    )) as unknown as { n: number }[];
    expect(n?.n).toBe(1);
  });

  it('keeps an unplaced message listed until it is placed', async () => {
    const m = await say(w.groupB, { userId: w.ownerId }, 'a message waiting to be placed');
    const before = await call(w.ownerTok, 'GET', room(w.groupB, '/unplaced'));
    expect((before.body.messages as { id: string }[]).map((x) => x.id)).toContain(m);
    const branch = await call(w.ownerTok, 'GET', `${room(w.groupB, '/branch')}?message=${m}`);
    expect(branch.body).toMatchObject({ message: { id: m, placed: false }, path: [] });
    await call(w.ownerTok, 'POST', room(w.groupB, '/place'), {
      message: m,
      acts: [
        { act: 'open', kind: 'fact', statement: 'Something was said that waited for placing' },
      ],
    });
    const after = await call(w.ownerTok, 'GET', room(w.groupB, '/unplaced'));
    expect((after.body.messages as { id: string }[]).map((x) => x.id)).not.toContain(m);
  });
});

describe('moving points', () => {
  let root = '';
  let detailId = '';
  it('attaches a detail, updates, reparents, refuses a cycle, and closes', async () => {
    const m1 = await say(w.groupA, { userId: w.ownerId }, 'where do we stand on the invoice?');
    const m2 = await say(w.groupA, { userId: w.ownerId }, 'it is the March one');
    const m3 = await say(w.groupA, { userId: w.ownerId }, 'thanks, that settles it');
    const open = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: m1,
      acts: [{ act: 'open', kind: 'question', statement: 'Status of an invoice is asked' }],
    });
    root = nodeOf(open).id as string;
    const attach = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: m2,
      acts: [
        {
          act: 'attach',
          node: root,
          kind: 'fact',
          statement: 'The invoice meant is the March one',
        },
      ],
    });
    expect(attach.status, detail(attach)).toBe(201);
    detailId = nodeOf(attach).id as string;
    expect(nodeOf(attach).parent).toBe(root);

    const branch = await call(w.ownerTok, 'GET', `${room(w.groupA, '/branch')}?message=${m2}`);
    expect((branch.body.path as Doc[]).map((n) => n.id)).toEqual([root, detailId]);

    const cycle = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: m3,
      acts: [{ act: 'reparent', node: root, parent: detailId }],
    });
    expect([cycle.status, code(cycle)]).toEqual([422, 'TREE_PARENT_CYCLE']);

    const close = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: m3,
      acts: [
        { act: 'update', node: root, statement: 'The March invoice status was asked and answered' },
        { act: 'close', node: root, state: 'closed' },
      ],
    });
    expect(close.status, detail(close)).toBe(201);
    const nodes = await call(w.ownerTok, 'GET', `${room(w.groupA, '/nodes')}?state=closed`);
    expect((nodes.body.nodes as Doc[]).map((n) => n.id)).toContain(root);
  });

  it('refuses to update or close a closed point, and unknown points, by name; the whole call rolls back', async () => {
    const m = await say(w.groupA, { userId: w.ownerId }, 'one more thing about that invoice');
    const closed = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: m,
      acts: [
        { act: 'open', kind: 'fact', statement: 'A new fact is opened first in this same call' },
        { act: 'update', node: root, statement: 'Trying to change a closed point' },
      ],
    });
    expect([closed.status, code(closed)]).toEqual([409, 'TREE_NODE_CLOSED']);
    const [n] = (await db.execute(
      sql`SELECT count(*)::int AS n FROM conversation_nodes WHERE born_message_id = ${m}`,
    )) as unknown as { n: number }[];
    expect(n?.n).toBe(0);
    const unknown = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: m,
      acts: [{ act: 'close', node: randomUUID(), state: 'dropped' }],
    });
    expect([unknown.status, code(unknown)]).toEqual([404, 'TREE_NODE_UNKNOWN']);
    // a closed point still takes a detail, as history
    const attach = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: m,
      acts: [
        {
          act: 'attach',
          node: root,
          kind: 'fact',
          statement: 'A late note joined the closed point',
        },
      ],
    });
    expect(attach.status, detail(attach)).toBe(201);
  });

  it('refuses a point of another room', async () => {
    const m = await say(w.groupB, { userId: w.ownerId }, 'a message in room B');
    const r = await call(w.ownerTok, 'POST', room(w.groupB, '/place'), {
      message: m,
      acts: [
        { act: 'attach', node: root, kind: 'fact', statement: 'A detail aimed at room A’s point' },
      ],
    });
    expect([r.status, code(r)]).toEqual([404, 'TREE_NODE_UNKNOWN']);
  });
});
