/**
 * ISS-2052 (REQ-143 BC-10): a person replacing a decision the agent made for them is a person-reversal; the
 * door records which decision a new one replaces, and the tree shadow counts the reversals.
 *
 * @direct-test-of packages/core/src/conversations/tree-ledgers.ts
 * @direct-test-of packages/core/src/conversations/tree-rules.ts
 * @direct-test-of packages/core/src/conversations/tree-shadow.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readTreeShadow } from '../../src/conversations/tree-shadow.js';
import { db } from '../../src/db/client.js';
import { conversationMessages } from '../../src/db/schema-conversations.js';
import {
  call,
  code,
  detail,
  room,
  type TreeWorld,
  treeWorld,
} from '../helpers/conversation-tree-world.js';
import { closeWorld } from '../helpers/ecosystem-world.js';

let w: TreeWorld;
let seq = 6_000_000;

const at = async (conv: string, by: string, when: string, content: string) => {
  seq += 1;
  const [row] = await db
    .insert(conversationMessages)
    .values({
      conversationId: conv,
      seq,
      role: 'user',
      content,
      authorUserId: by,
      authorKey: by,
      createdAt: new Date(when),
    })
    .returning({ id: conversationMessages.id });
  if (!row) throw new Error('no message');
  return row.id;
};

async function expectEffective(id: string) {
  const [row] = (await db.execute(
    sql`SELECT state FROM conversation_decisions WHERE id = ${id}`,
  )) as unknown as { state: string }[];
  expect(row?.state).toBe('effective');
}

beforeAll(async () => {
  w = await treeWorld();
}, 120_000);

afterAll(closeWorld);

describe('a person replaces a decision the agent made for them (ISS-2052)', () => {
  const subject = 'Which carrier ships the March orders';
  let agentMade = '';
  let said = '';

  it('the agent decides on an assumption and a precedent, each naming which', async () => {
    said = await at(
      w.groupA,
      w.ownerId,
      '2026-12-22T08:00:00Z',
      'ship the March orders when ready',
    );
    const bare = await call(w.ownerTok, 'POST', room(w.groupA, '/decisions'), {
      decidedBy: w.ownerId,
      subject,
      statement: 'The usual carrier ships the March orders',
      evidence: [said],
      basis: 'assumption',
    });
    expect([bare.status, code(bare)]).toEqual([400, 'BAD_REQUEST']);
    expect(detail(bare)).toContain('conditions');
    const r = await call(w.ownerTok, 'POST', room(w.groupA, '/decisions'), {
      decidedBy: w.ownerId,
      subject,
      kind: 'carrier choice',
      statement: 'The usual carrier ships the March orders',
      conditions: 'Assumed the usual carrier, as no other was named',
      evidence: [said],
      basis: 'assumption',
    });
    expect(r.status, detail(r)).toBe(201);
    expect(r.body).toMatchObject({ basis: 'assumption', state: 'effective' });
    agentMade = r.body.id as string;
  });

  it('a replacement names the decision it replaces: neither a missing nor a wrong one passes', async () => {
    const reply = await at(
      w.groupA,
      w.ownerId,
      '2026-12-22T09:00:00Z',
      'no, use the express carrier',
    );
    const body = {
      decidedBy: w.ownerId,
      subject,
      statement: 'The express carrier ships the March orders',
      evidence: [reply],
    };
    const missing = await call(w.ownerTok, 'POST', room(w.groupA, '/decisions'), body);
    expect([missing.status, code(missing)]).toEqual([422, 'TREE_DECISION_REPLACES_MISSING']);
    expect(detail(missing)).toContain(agentMade);
    const wrong = await call(w.ownerTok, 'POST', room(w.groupA, '/decisions'), {
      ...body,
      replaces: reply,
    });
    expect([wrong.status, code(wrong)]).toEqual([409, 'TREE_DECISION_REPLACES_MISMATCH']);
    expect(detail(wrong)).toContain(agentMade);
    const agentOverPerson = await call(w.ownerTok, 'POST', room(w.groupA, '/decisions'), {
      ...body,
      basis: 'precedent',
      conditions: 'The precedent for carrier choices',
      replaces: agentMade,
    });
    expect(agentOverPerson.status, detail(agentOverPerson)).toBe(201);
    await expectEffective(agentOverPerson.body.id as string);
    const stated = await call(w.ownerTok, 'POST', room(w.groupA, '/decisions'), {
      ...body,
      statement: 'The express carrier ships the March orders, said the owner',
      replaces: agentOverPerson.body.id,
    });
    expect(stated.status, detail(stated)).toBe(201);
    expect(stated.body).toMatchObject({ basis: 'stated', replaced: agentOverPerson.body.id });
  });

  it('the shadow counts the person-reversals per case and per project, and not the agent replacing its own', async () => {
    const report = await readTreeShadow(w.project, 90);
    expect(report.decisions).toMatchObject({
      agentMade: 2,
      personReversals: 1,
      personReversalRate: 0.5,
    });
    expect(report.decisions.personReversalsPerCase).toHaveLength(1);
    expect(report.decisions.personReversalsPerCase[0]).toMatchObject({ reversals: 1 });
    expect(report.notMeasured.join(' ')).not.toContain('person-reversals of AUTONOMOUS');
  });
});
