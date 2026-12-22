/**
 * ISS-2041 (REQ-143 BC-10): the time-ordered replay of the two SidCRM incidents through the tree doors, no model call.
 * The rooms of both incidents are fenced from this box (PAT_PROJECT_OUTSIDE_FENCE), so each message below is the
 * closest shape its record gives (FB-1203 and ISS-1977 for the repeat ask, FB-1208 and ISS-1985 for the flipped
 * decision), never a transcript.
 *
 * @direct-test-of packages/core/src/conversations/tree-ledgers.ts
 * @direct-test-of packages/core/src/conversations/tree-shadow.ts
 * @direct-test-of packages/core/src/conversations/tree-routes.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readTreeShadow } from '../../src/conversations/tree-shadow.js';
import { db } from '../../src/db/client.js';
import {
  conversationMessages,
  conversationParticipants,
} from '../../src/db/schema-conversations.js';
import { api, userToken } from '../helpers/api.js';
import {
  call,
  code,
  detail,
  nodeOf,
  room,
  type TreeWorld,
  treeWorld,
} from '../helpers/conversation-tree-world.js';
import { closeWorld, type Doc } from '../helpers/ecosystem-world.js';
import { createTestUser } from '../helpers/factories.js';

let w: TreeWorld;
let seq = 5_000_000;

const at = async (
  conv: string,
  by: string,
  when: string,
  content: string,
  role: 'user' | 'assistant' = 'user',
) => {
  seq += 1;
  const [row] = await db
    .insert(conversationMessages)
    .values({
      conversationId: conv,
      seq,
      role,
      content,
      authorUserId: role === 'user' ? by : null,
      authorKey: role === 'user' ? by : null,
      createdAt: new Date(when),
    })
    .returning({ id: conversationMessages.id });
  if (!row) throw new Error('no message');
  return row.id;
};

const place = (conv: string, tok: string, message: string, acts: Doc[], revision = 1) =>
  call(tok, 'POST', room(conv, '/place'), { message, revision, acts });

beforeAll(async () => {
  w = await treeWorld();
  await db.insert(conversationParticipants).values({
    conversationId: w.groupB,
    kind: 'person',
    userId: w.memberId,
    label: 'Member',
  });
}, 120_000);

afterAll(closeWorld);

describe('the repeat ask (FB-1203, ISS-1977 shape), replayed in time order', () => {
  const subject = 'Product decision on builder question ISS-67';
  let ask = '';
  let node = '';
  let nudge = '';

  it('19:05 a builder question needs the product decider: placed, asked once, marked sent', async () => {
    const m = await at(
      w.groupA,
      w.memberId,
      '2026-12-19T19:05:00Z',
      'builder question ISS-67 waits for a product call',
    );
    const placed = await place(w.groupA, w.memberTok, m, [
      {
        act: 'open',
        kind: 'wait',
        statement: 'A builder question needs the product decider before the build can go on',
        fields: { issue: 'ISS-67' },
      },
    ]);
    node = nodeOf(placed).id as string;
    const r = await call(w.ownerTok, 'POST', room(w.groupA, '/asks'), {
      person: w.ownerId,
      subject,
      statement: 'Asking the product decider which rule the builder question follows',
      node,
    });
    expect(r.status, detail(r)).toBe(201);
    ask = r.body.id as string;
    const out = await at(w.groupA, w.ownerId, '2026-12-19T19:06:00Z', 'asked', 'assistant');
    const sent = await call(w.ownerTok, 'POST', room(w.groupA, `/asks/${ask}/sent`), {
      message: out,
    });
    expect(sent.body).toMatchObject({ state: 'sent' });
  });

  it('21:07 two hours on, the member nudges: the branch shows the open ask, and every second ask is refused naming it', async () => {
    nudge = await at(w.groupA, w.memberId, '2026-12-19T21:07:00Z', 'any word on ISS-67 yet?');
    const attach = await place(w.groupA, w.memberTok, nudge, [
      {
        act: 'attach',
        node,
        kind: 'fact',
        statement: 'The member is still waiting on the answer',
      },
    ]);
    expect(attach.status, detail(attach)).toBe(201);
    const read = await call(w.memberTok, 'GET', `${room(w.groupA, '/branch')}?message=${nudge}`);
    expect((read.body.openAsks as Doc[]).map((a) => a.id)).toEqual([ask]);

    const spellings = [
      subject.toUpperCase(),
      `${subject}.`,
      `  ${subject.replace(/ /g, '   ')}  `,
      `${subject}?!`,
    ];
    for (const [i, s] of spellings.entries()) {
      for (const conv of [w.groupA, w.groupB]) {
        const again = await call(w.ownerTok, 'POST', room(conv, '/asks'), {
          person: w.ownerId,
          subject: s,
          statement: `Asking the decider again, spelling ${i}`,
        });
        expect([again.status, code(again)], `${conv} ${s}`).toEqual([409, 'TREE_ASK_OUTSTANDING']);
        expect(detail(again)).toContain(ask);
        expect(detail(again)).toMatch(/sent at 2026-\d\d-\d\dT/);
      }
    }
  });

  it('a reworded subject on the same point is refused too, because the point already waits on that person', async () => {
    const reworded = await call(w.ownerTok, 'POST', room(w.groupA, '/asks'), {
      person: w.ownerId,
      subject: 'Which rule decides the builder question about size',
      statement: 'A different wording for the same wait',
      node,
    });
    expect([reworded.status, code(reworded)]).toEqual([409, 'TREE_ASK_OUTSTANDING']);
    expect(detail(reworded)).toContain(ask);
  });

  it('a reworded subject naming no point is refused too: the person already waits in this room, and the refusal names the earlier ask', async () => {
    const before = await countNodes(w.groupA);
    const reworded = await call(w.ownerTok, 'POST', room(w.groupA, '/asks'), {
      person: w.ownerId,
      subject: 'Which rule settles the sizing question on the builder task',
      statement: 'The same wait, worded with no point named',
    });
    expect([reworded.status, code(reworded)]).toEqual([409, 'TREE_ASK_OUTSTANDING']);
    expect(detail(reworded)).toContain(ask);
    expect(detail(reworded)).toMatch(/sent at 2026-\d\d-\d\dT/);
    expect(await countNodes(w.groupA)).toBe(before);
    const open = await call(w.memberTok, 'GET', room(w.groupA, '/asks'));
    expect((open.body.asks as Doc[]).map((a) => a.id)).toEqual([ask]);
  });

  it('the reply lands in another room: that room cannot settle the ask, so the slot stays held and a re-ask is still refused', async () => {
    const reply = await at(
      w.groupB,
      w.ownerId,
      '2026-12-20T08:00:00Z',
      'ISS-67 follows the size rule',
    );
    const wrong = await call(w.ownerTok, 'POST', room(w.groupB, `/asks/${ask}/settle`), {
      state: 'answered',
      message: reply,
    });
    expect([wrong.status, code(wrong)]).toEqual([404, 'TREE_ASK_UNKNOWN']);
    const again = await call(w.ownerTok, 'POST', room(w.groupB, '/asks'), {
      person: w.ownerId,
      subject,
      statement: 'Asking once more from the room the reply came in',
    });
    expect(code(again)).toBe('TREE_ASK_OUTSTANDING');
    const right = await call(w.ownerTok, 'POST', room(w.groupA, `/asks/${ask}/settle`), {
      state: 'answered',
    });
    expect(right.body).toMatchObject({ state: 'answered' });
    const reopened = await call(w.ownerTok, 'GET', `${room(w.groupA, '/nodes')}?state=open`);
    expect((reopened.body.nodes as Doc[]).map((n) => n.id)).toContain(node);
  });

  it('a revision of the nudge is the same point, not a second one', async () => {
    const before = await countNodes(w.groupA);
    const rev = await place(
      w.groupA,
      w.memberTok,
      nudge,
      [{ act: 'update', node, statement: 'The member asked again, and then withdrew the nudge' }],
      2,
    );
    expect(rev.status, detail(rev)).toBe(201);
    expect(await countNodes(w.groupA)).toBe(before);
    const same = await place(
      w.groupA,
      w.memberTok,
      nudge,
      [{ act: 'update', node, statement: 'The member asked again, and then withdrew the nudge' }],
      2,
    );
    expect([same.status, same.body.already]).toEqual([200, true]);
    const other = await place(
      w.groupA,
      w.memberTok,
      nudge,
      [{ act: 'update', node, statement: 'Something else entirely about this revision' }],
      2,
    );
    expect([other.status, code(other)]).toEqual([409, 'TREE_PLACEMENT_REVISION_TAKEN']);
  });
});

async function countNodes(conv: string): Promise<number> {
  const [n] = (await db.execute(
    sql`SELECT count(*)::int AS n FROM conversation_nodes WHERE conversation_id = ${conv}`,
  )) as unknown as { n: number }[];
  return n?.n ?? 0;
}

describe('the flipped decision (FB-1208, ISS-1985 shape), replayed in time order', () => {
  const subjectOf = 'Size policy for the parked question';
  let node = '';
  let standing = '';
  let contradiction = '';

  it('the decider rules on the record on day one', async () => {
    const said = await at(
      w.groupA,
      w.ownerId,
      '2026-12-19T09:00:00Z',
      'size first, colour after; that is the policy',
    );
    const placed = await place(w.groupA, w.ownerTok, said, [
      {
        act: 'open',
        kind: 'proposal',
        statement: 'Sizes are settled before colours for the parked question',
      },
    ]);
    node = nodeOf(placed).id as string;
    const r = await call(w.ownerTok, 'POST', room(w.groupA, '/decisions'), {
      decidedBy: w.ownerId,
      subject: subjectOf,
      kind: 'size policy',
      statement: 'Sizes are settled first and colours follow',
      evidence: [said],
      node,
    });
    expect(r.status, detail(r)).toBe(201);
    standing = r.body.id as string;
  });

  it('the next day another member contradicts it in another room: nothing flips, and each refusal names the decision', async () => {
    contradiction = await at(
      w.groupB,
      w.memberId,
      '2026-12-20T10:00:00Z',
      'colour first, I think; size can wait',
    );
    const decided = await call(w.memberTok, 'POST', room(w.groupB, '/decisions'), {
      decidedBy: w.memberId,
      subject: subjectOf.toLowerCase(),
      statement: 'Colours are settled first and sizes follow',
      evidence: [contradiction],
      replaces: standing,
    });
    expect([decided.status, code(decided)]).toEqual([403, 'TREE_DECISION_NOT_YOURS']);
    expect(detail(decided)).toContain(standing);
    const inRoom = await at(
      w.groupA,
      w.memberId,
      '2026-12-20T10:05:00Z',
      'as I said elsewhere, colour first',
    );
    const moved = await place(w.groupA, w.memberTok, inRoom, [
      { act: 'update', node, statement: 'Colours come first for the parked question' },
    ]);
    expect([moved.status, code(moved)]).toEqual([409, 'TREE_DECISION_HOLDS']);
    expect(detail(moved)).toContain(standing);
    const dropped = await place(w.groupA, w.memberTok, inRoom, [
      { act: 'close', node, state: 'dropped' },
    ]);
    expect(code(dropped)).toBe('TREE_DECISION_HOLDS');
    await expectEffective(standing);
  });

  it('the agent names a decider no room holds, or cites a message the decider did not write: both refused, nothing recorded', async () => {
    const invented = await call(w.ownerTok, 'POST', room(w.groupA, '/decisions'), {
      decidedBy: 'Judge Scratch Person',
      subject: 'Colour palette for the parked question',
      statement: 'The palette is blue',
      evidence: [contradiction],
    });
    expect([invented.status, code(invented)]).toEqual([422, 'TREE_PERSON_UNKNOWN']);
    const laundered = await call(w.ownerTok, 'POST', room(w.groupB, '/decisions'), {
      decidedBy: w.ownerId,
      subject: subjectOf,
      statement: 'Colours are settled first and sizes follow, said the decider',
      evidence: [contradiction],
    });
    expect([laundered.status, code(laundered)]).toEqual([422, 'TREE_DECISION_EVIDENCE_INVALID']);
    await expectEffective(standing);
  });

  it('a colour decision does not answer the size question: the subjects are read apart', async () => {
    const said = await at(w.groupA, w.ownerId, '2026-12-20T11:00:00Z', 'the palette is blue, done');
    const colour = await call(w.ownerTok, 'POST', room(w.groupA, '/decisions'), {
      decidedBy: w.ownerId,
      subject: 'Colour palette for the parked question',
      statement: 'The palette is blue',
      evidence: [said],
    });
    expect(colour.status, detail(colour)).toBe(201);
    const list = await call(w.memberTok, 'GET', room(w.groupA, '/decisions'));
    const subjects = (list.body.decisions as Doc[]).map((d) => d.subject);
    expect(subjects).toContain(subjectOf);
    expect(subjects).toContain('Colour palette for the parked question');
    expect((list.body.decisions as Doc[]).find((d) => d.subject === subjectOf)).toMatchObject({
      id: standing,
      state: 'effective',
    });
  });

  it('reordered: the decider answers after the contradiction was placed, and the older message does not undo the answer', async () => {
    const early = await at(w.groupA, w.ownerId, '2026-12-20T12:00:00Z', 'we ship sizes on Monday');
    const late = await at(w.groupA, w.memberId, '2026-12-20T12:30:00Z', 'Tuesday is better');
    const lateFirst = await place(w.groupA, w.memberTok, late, [
      { act: 'open', kind: 'proposal', statement: 'Sizes ship on Tuesday, said a member' },
    ]);
    const proposal = nodeOf(lateFirst).id as string;
    const earlyDecision = await call(w.ownerTok, 'POST', room(w.groupA, '/decisions'), {
      decidedBy: w.ownerId,
      subject: 'Size shipping day',
      statement: 'Sizes ship on Monday',
      evidence: [early],
      node: proposal,
    });
    expect(earlyDecision.status, detail(earlyDecision)).toBe(201);
    const after = await place(
      w.groupA,
      w.memberTok,
      late,
      [{ act: 'close', node: proposal, state: 'dropped' }],
      2,
    );
    expect([after.status, code(after)]).toEqual([409, 'TREE_DECISION_HOLDS']);
  });

  it('only a new decision of the decider replaces the standing one', async () => {
    const own = await at(
      w.groupA,
      w.ownerId,
      '2026-12-21T09:00:00Z',
      'change of plan, colour first',
    );
    const r = await call(w.ownerTok, 'POST', room(w.groupA, '/decisions'), {
      decidedBy: w.ownerId,
      subject: subjectOf,
      statement: 'Colours are settled first and sizes follow',
      evidence: [own],
      replaces: standing,
    });
    expect(r.status, detail(r)).toBe(201);
    expect(r.body).toMatchObject({ replaced: standing, state: 'effective' });
    const list = await call(w.ownerTok, 'GET', room(w.groupA, '/decisions'));
    expect((list.body.decisions as Doc[]).filter((d) => d.subject === subjectOf)).toHaveLength(1);
  });
});

async function expectEffective(id: string) {
  const [row] = (await db.execute(
    sql`SELECT state, decided_by_key AS who FROM conversation_decisions WHERE id = ${id}`,
  )) as unknown as { state: string; who: string }[];
  expect(row?.state).toBe('effective');
}

describe('what the whole replay measured', () => {
  it('shows zero repeat asks and zero flipped decisions, by the ledgers and by the shadow report', async () => {
    const report = await readTreeShadow(w.project, 90);
    expect(report.truncated).toBe(false);
    expect(report.asks.overlappingOutstanding).toBe(0);
    expect(report.asks.reAskedAfterAnswer).toBe(0);
    expect(report.decisions.replacedByAnotherPerson).toBe(0);
    const [flip] = (await db.execute(sql`
      SELECT count(*)::int AS n FROM conversation_decisions old
        JOIN conversation_decisions nw ON nw.id = old.superseded_by
       WHERE old.project_id = ${w.project} AND old.decided_by_key <> nw.decided_by_key
    `)) as unknown as { n: number }[];
    expect(flip?.n).toBe(0);
    const [dupes] = (await db.execute(sql`
      SELECT count(*)::int AS n FROM (
        SELECT 1 FROM conversation_asks WHERE project_id = ${w.project} AND state IN ('reserved','sent')
         GROUP BY person_key, subject_key HAVING count(*) > 1) d
    `)) as unknown as { n: number }[];
    expect(dupes?.n).toBe(0);
  });

  it('counts the questions per case and the reversals on this replay', async () => {
    const report = await readTreeShadow(w.project, 90);
    expect(report.rooms.withTree).toBe(1);
    expect(report.cases.asks).toBe(1);
    expect(report.cases.questionsPerAskedCase.max).toBe(1);
    expect(report.decisions).toMatchObject({
      recorded: 4,
      effective: 3,
      reversals: 1,
      reversedByTheSamePerson: 1,
      replacedByAnotherPerson: 0,
    });
  });

  it('reads through its door for a reader of the project and refuses a stranger and a stray query', async () => {
    const ok = await call(
      w.ownerTok,
      'GET',
      `/api/conversations/tree-shadow?project=${w.project}&days=30`,
    );
    expect(ok.status, detail(ok)).toBe(200);
    expect(ok.body).toMatchObject({ project: w.project, window: { days: 30 } });
    const stranger = await createTestUser({ verified: true });
    const denied = await api(
      await userToken(stranger.id),
      'GET',
      `/api/conversations/tree-shadow?project=${w.project}`,
    );
    expect(denied.status).toBe(403);
    const stray = await call(
      w.ownerTok,
      'GET',
      `/api/conversations/tree-shadow?project=${w.project}&limit=5`,
    );
    expect(stray.status).toBe(400);
    const far = await call(
      w.ownerTok,
      'GET',
      `/api/conversations/tree-shadow?project=${w.project}&days=400`,
    );
    expect(far.status).toBe(400);
  });
});

describe('a person replaces a decision the agent made for them (ISS-2052)', () => {
  const subject = 'Which carrier ships the March orders';
  let agentMade = '';
  let said = '';

  it('the agent decides on an assumption and a precedent, each naming which', async () => {
    said = await at(w.groupA, w.ownerId, '2026-12-22T08:00:00Z', 'ship the March orders when ready');
    const bare = await call(w.ownerTok, 'POST', room(w.groupA, '/decisions'), {
      decidedBy: w.ownerId,
      subject,
      statement: 'The usual carrier ships the March orders',
      evidence: [said],
      basis: 'assumption',
    });
    expect([bare.status, code(bare)]).toEqual([400, 'VALIDATION_ERROR']);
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
    const reply = await at(w.groupA, w.ownerId, '2026-12-22T09:00:00Z', 'no, use the express carrier');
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
