/**
 * ISS-2039 (REQ-143 BC-9): a row born in a one-to-one room is never selected for a group room, filtered in the
 * query before retrieval, for points, asks, decisions and a message's branch; and one group room never reads
 * another's points, nor a customer's asks and decisions: only a Forge account's are project-wide.
 *
 * @direct-test-of packages/core/src/conversations/tree-read.ts
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  conversationMessages,
  conversationParticipants,
} from '../../src/db/schema-conversations.js';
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
        `${room(w.groupB, '/nodes')}?state=open&state=waiting&state=decided`,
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

  it("never hands a group room's points, or a customer's asks and decisions, to another group room of the same project", async () => {
    const fromB = await say(w.groupB, { userId: w.ownerId }, 'we pay suppliers on the fifteenth');
    const placedB = await call(w.ownerTok, 'POST', room(w.groupB, '/place'), {
      message: fromB,
      acts: [{ act: 'open', kind: 'fact', statement: 'Supplier payments run mid-month' }],
    });
    expect(placedB.status, detail(placedB)).toBe(201);
    // a customer of room B: an outside person, known by the transport's key alone
    await db.insert(conversationParticipants).values({
      conversationId: w.groupB,
      kind: 'person',
      externalKey: 'cust-1',
      label: 'Customer One',
    });
    const [custMsg] = await db
      .insert(conversationMessages)
      .values({
        conversationId: w.groupB,
        seq: 1_500_000_000 + Math.floor(Math.random() * 1e6),
        role: 'user',
        content: 'we agree to net-45 terms for our account',
        authorKey: 'cust-1',
      })
      .returning({ id: conversationMessages.id });
    const custDecision = await call(w.ownerTok, 'POST', room(w.groupB, '/decisions'), {
      decidedBy: 'cust-1',
      subject: 'Customer payment terms',
      statement: 'The account is on net-45 payment terms',
      evidence: [custMsg?.id],
    });
    expect(custDecision.status, detail(custDecision)).toBe(201);
    const custAsk = await call(w.ownerTok, 'POST', room(w.groupB, '/asks'), {
      person: 'cust-1',
      subject: 'Customer invoice address',
      statement: 'Which address the invoices go to',
    });
    expect(custAsk.status, detail(custAsk)).toBe(201);
    // a decision and an ask of a Forge account of the project are the team's, project-wide
    const teamSaid = await say(w.groupB, { userId: w.ownerId }, 'we keep the weekly release train');
    const teamDecision = await call(w.ownerTok, 'POST', room(w.groupB, '/decisions'), {
      decidedBy: w.ownerId,
      subject: 'Release cadence',
      statement: 'Releases stay on the weekly train',
      evidence: [teamSaid],
    });
    expect(teamDecision.status, detail(teamDecision)).toBe(201);
    const teamAsk = await call(w.ownerTok, 'POST', room(w.groupB, '/asks'), {
      person: w.ownerId,
      subject: 'Release freeze dates',
      statement: 'Which dates the freeze covers',
    });
    expect(teamAsk.status, detail(teamAsk)).toBe(201);

    // another group room of the same project: its own rows only, plus the team's project-wide ones
    const nodesA = detail(await call(w.ownerTok, 'GET', `${room(w.groupA, '/nodes')}?state=open`));
    expect(nodesA).not.toContain('Supplier payments run mid-month');
    const decisionsA = detail(await call(w.ownerTok, 'GET', room(w.groupA, '/decisions')));
    expect(decisionsA).toContain('Release cadence');
    expect(decisionsA).not.toContain('Customer payment terms');
    expect(decisionsA).not.toContain('net-45');
    const asksA = detail(await call(w.ownerTok, 'GET', room(w.groupA, '/asks')));
    expect(asksA).toContain('Release freeze dates');
    expect(asksA).not.toContain('Customer invoice address');
    const precedentsA = detail(
      await call(w.ownerTok, 'GET', `${room(w.groupA, '/precedents')}?subject=payment%20terms`),
    );
    expect(precedentsA).not.toContain('net-45');
    // the room that wrote them reads them all
    const decisionsB = detail(await call(w.ownerTok, 'GET', room(w.groupB, '/decisions')));
    expect(decisionsB).toContain('Customer payment terms');
    // and the old `?scope=project` is refused by name rather than silently ignored
    const stale = await call(w.ownerTok, 'GET', `${room(w.groupA, '/nodes')}?scope=project`);
    expect([stale.status, detail(stale)]).toEqual([400, expect.stringContaining('scope')]);
    // another project's room never reads either project-wide row
    const otherDecisions = detail(await call(w.ownerTok, 'GET', room(w.otherGroup, '/decisions')));
    expect(otherDecisions).not.toContain('Release cadence');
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
