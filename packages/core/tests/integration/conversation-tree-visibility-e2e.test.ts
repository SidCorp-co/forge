/**
 * ISS-2039 (REQ-143 BC-9): a row born in a one-to-one room is never selected for a group room, filtered in the
 * query before retrieval, for points, asks, decisions and a message's branch.
 *
 * @direct-test-of packages/core/src/conversations/tree-read.ts
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

describe('visibility is filtered before retrieval (BC-9)', () => {
  it('never hands a node, ask or decision born in a one-to-one room to a group room', async () => {
    const privateSaid = await say(
      w.dm,
      { userId: w.ownerId },
      'between us: the supplier will raise prices in May',
    );
    const placed = await call(w.ownerTok, 'POST', room(w.dm, '/place'), {
      message: privateSaid,
      acts: [
        {
          act: 'open',
          kind: 'fact',
          statement: 'The supplier is expected to raise prices in the spring',
          project: w.project,
        },
      ],
    });
    expect(placed.status, detail(placed)).toBe(201);
    expect(nodeOf(placed).visibility).toBe('private');
    const dmAsk = await call(w.ownerTok, 'POST', room(w.dm, '/asks'), {
      person: w.ownerId,
      subject: 'Supplier price rise',
      statement: 'Whether the price rise is confirmed',
    });
    expect(dmAsk.status, detail(dmAsk)).toBe(201);
    expect(dmAsk.body.visibility).toBe('private');
    const dmDecision = await call(w.ownerTok, 'POST', room(w.dm, '/decisions'), {
      decidedBy: w.ownerId,
      subject: 'Supplier switch',
      statement: 'No supplier switch before the summer',
      evidence: [privateSaid],
    });
    expect(dmDecision.status, detail(dmDecision)).toBe(201);

    // a group room about the same project, reading every way it can
    const seen = [
      await call(
        w.ownerTok,
        'GET',
        `${room(w.groupB, '/nodes')}?scope=project&state=open&state=waiting&state=decided`,
      ),
      await call(w.ownerTok, 'GET', room(w.groupB, '/asks')),
      await call(w.ownerTok, 'GET', room(w.groupB, '/decisions')),
      await call(
        w.ownerTok,
        'GET',
        `${room(w.groupB, '/branch')}?message=${await say(w.groupB, { userId: w.ownerId }, 'what did the supplier say?')}`,
      ),
    ];
    for (const r of seen) {
      expect(r.status, detail(r)).toBe(200);
      const text = detail(r);
      expect(text).not.toContain('supplier is expected');
      expect(text).not.toContain('Supplier price rise');
      expect(text).not.toContain('Supplier switch');
      expect(text).not.toContain(privateSaid);
    }
    // the private room reads its own
    const own = await call(w.ownerTok, 'GET', `${room(w.dm, '/nodes')}?state=open`);
    expect(detail(own)).toContain('supplier is expected');
    expect(detail(await call(w.ownerTok, 'GET', room(w.dm, '/asks')))).toContain(
      'Supplier price rise',
    );
    expect(detail(await call(w.ownerTok, 'GET', room(w.dm, '/decisions')))).toContain(
      'Supplier switch',
    );
  });

  it("does hand a group room's rows to another group room of the same project, and to none of another project", async () => {
    const fromB = await say(w.groupB, { userId: w.ownerId }, 'we pay suppliers on the fifteenth');
    await call(w.ownerTok, 'POST', room(w.groupB, '/place'), {
      message: fromB,
      acts: [{ act: 'open', kind: 'fact', statement: 'Supplier payments run mid-month' }],
    });
    const inA = await call(w.ownerTok, 'GET', `${room(w.groupA, '/nodes')}?scope=project`);
    expect(detail(inA)).toContain('Supplier payments run mid-month');
    // a room that stays in its channel scope sees only its own
    const channelOnly = await call(w.ownerTok, 'GET', room(w.groupA, '/nodes'));
    expect(detail(channelOnly)).not.toContain('Supplier payments run mid-month');
    const inOther = await call(w.ownerTok, 'GET', `${room(w.otherGroup, '/nodes')}?scope=project`);
    expect(detail(inOther)).not.toContain('Supplier payments run mid-month');
  });

  it('still refuses a repeat ask whose earlier ask is private, without showing its wording', async () => {
    const r = await call(w.ownerTok, 'POST', room(w.groupB, '/asks'), {
      person: w.ownerId,
      subject: 'Supplier price rise',
      statement: 'Is the supplier raising prices',
    });
    expect([r.status, code(r)]).toEqual([409, 'TREE_ASK_OUTSTANDING']);
    expect(detail(r)).toContain('one-to-one room');
    expect(detail(r)).not.toContain('Whether the price rise is confirmed');
  });
});
