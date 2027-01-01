/**
 * ISS-2039 (REQ-143 BC-5, BC-6): the outstanding-asks ledger and the effective-decisions ledger over HTTP. A second
 * outstanding ask of a person on a subject is refused naming the earlier one; a decision holds until the right
 * person replaces it.
 *
 * @direct-test-of packages/core/src/conversations/tree-ledgers.ts
 * @direct-test-of packages/core/src/conversations/tree-routes.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { closeWorld, type Doc, refusedByDb } from '../helpers/ecosystem-world.js';
import { createTestUser } from '../helpers/factories.js';

let w: TreeWorld;

beforeAll(async () => {
  w = await treeWorld();
}, 120_000);

afterAll(closeWorld);

describe('the outstanding-asks ledger (BC-5)', () => {
  let askId = '';
  const ask = (conv: string, over: Record<string, unknown> = {}) =>
    call(w.ownerTok, 'POST', room(conv, '/asks'), {
      person: w.ownerId,
      subject: 'Refund policy for late deliveries',
      statement: 'Which refund applies to a late delivery',
      ...over,
    });

  it('reserves the slot before the question is sent', async () => {
    const r = await ask(w.groupA);
    expect(r.status, detail(r)).toBe(201);
    askId = r.body.id as string;
    expect(r.body).toMatchObject({
      state: 'reserved',
      sentAt: null,
      project: w.project,
      visibility: 'group',
    });
  });

  it('refuses a repeat on the same subject naming the earlier ask and its time, whatever the spelling or the room', async () => {
    const again = await ask(w.groupA, { subject: 'refund  policy for late deliveries.' });
    expect([again.status, code(again)]).toEqual([409, 'TREE_ASK_OUTSTANDING']);
    expect(detail(again)).toContain(askId);
    expect(detail(again)).toMatch(/reserved at \d{4}-\d\d-\d\dT/);
    const elsewhere = await ask(w.groupB);
    expect(code(elsewhere)).toBe('TREE_ASK_OUTSTANDING');
    expect(detail(elsewhere)).toContain(askId);
    // the earlier ask's wording is not shown outside the room it was asked in
    expect(detail(elsewhere)).not.toContain('Which refund applies');
    const [n] = (await db.execute(
      sql`SELECT count(*)::int AS n FROM conversation_asks WHERE subject_key LIKE 'refund policy%'`,
    )) as unknown as { n: number }[];
    expect(n?.n).toBe(1);
  });

  it('an ask naming no point creates its point, which waits on the person and holds the ask', async () => {
    await say(w.groupA, { userId: w.ownerId }, 'which courier handles the returns');
    const r = await call(w.ownerTok, 'POST', room(w.groupA, '/asks'), {
      person: w.memberId,
      subject: 'Which courier handles returns',
      statement: 'Asking which courier handles the returns',
    });
    expect(r.status, detail(r)).toBe(201);
    expect(r.body.node).toEqual(expect.any(String));
    const nodes = await call(w.ownerTok, 'GET', `${room(w.groupA, '/nodes')}?state=waiting`);
    expect((nodes.body.nodes as { id: string }[]).map((n) => n.id)).toContain(r.body.node);
    const again = await call(w.ownerTok, 'POST', room(w.groupA, '/asks'), {
      person: w.memberId,
      subject: 'Courier for the returns, reworded',
      statement: 'The same wait, worded again',
    });
    expect([again.status, code(again)]).toEqual([409, 'TREE_ASK_OUTSTANDING']);
    expect(detail(again)).toContain(r.body.id as string);
    await call(w.ownerTok, 'POST', room(w.groupA, `/asks/${r.body.id}/settle`), {
      state: 'withdrawn',
    });
  });

  it('a second pointless ask to the same person in the room is refused whatever its subject, naming the earlier ask', async () => {
    const other = await ask(w.groupA, { subject: 'Which courier handles returns again' });
    expect([other.status, code(other)]).toEqual([409, 'TREE_ASK_OUTSTANDING']);
    expect(detail(other)).toContain(askId);
  });

  it('takes one slot under two parallel reserves', async () => {
    const subject = 'Which carrier to use this week';
    const both = await Promise.all([ask(w.groupA, { subject }), ask(w.groupB, { subject })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('holds the slot once sent, and frees it only when settled', async () => {
    const reply = await say(
      w.groupA,
      { userId: w.ownerId },
      'the question as it went out',
      'assistant',
    );
    const sent = await call(w.ownerTok, 'POST', room(w.groupA, `/asks/${askId}/sent`), {
      message: reply,
    });
    expect(sent.body).toMatchObject({ state: 'sent' });
    expect(sent.body.sentAt).not.toBeNull();
    const still = await ask(w.groupA);
    expect(code(still)).toBe('TREE_ASK_OUTSTANDING');
    expect(detail(still)).toMatch(/sent at \d{4}-\d\d-\d\dT/);
    const settled = await call(w.ownerTok, 'POST', room(w.groupA, `/asks/${askId}/settle`), {
      state: 'answered',
    });
    expect(settled.body).toMatchObject({ state: 'answered' });
    expect(settled.body.settledAt).not.toBeNull();
    const twice = await call(w.ownerTok, 'POST', room(w.groupA, `/asks/${askId}/settle`), {
      state: 'withdrawn',
    });
    expect([twice.status, code(twice)]).toEqual([409, 'TREE_ASK_SETTLED']);
    expect((await ask(w.groupA)).status).toBe(201);
  });

  it('marks the point it kept waiting, and opens it again when the ask is settled', async () => {
    const m = await say(
      w.groupA,
      { userId: w.ownerId },
      'what is the cutoff for same-day dispatch?',
    );
    const placed = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: m,
      acts: [
        { act: 'open', kind: 'wait', statement: 'The cutoff for same-day dispatch is unknown' },
      ],
    });
    const node = nodeOf(placed).id as string;
    const reserved = await ask(w.groupA, { subject: 'Same-day dispatch cutoff', node });
    expect(reserved.status, detail(reserved)).toBe(201);
    const waiting = await call(w.ownerTok, 'GET', `${room(w.groupA, '/nodes')}?state=waiting`);
    expect((waiting.body.nodes as Doc[]).map((n) => n.id)).toContain(node);
    await call(w.ownerTok, 'POST', room(w.groupA, `/asks/${reserved.body.id}/settle`), {
      state: 'withdrawn',
    });
    const open = await call(w.ownerTok, 'GET', `${room(w.groupA, '/nodes')}?state=open`);
    expect((open.body.nodes as Doc[]).map((n) => n.id)).toContain(node);
  });

  it('refuses a person the room does not hold, a project outside its scope and a settle of an unknown ask', async () => {
    const stranger = await ask(w.groupA, { person: randomUUID(), subject: 'Anything at all' });
    expect([stranger.status, code(stranger)]).toEqual([422, 'TREE_PERSON_UNKNOWN']);
    expect(detail(stranger)).toContain('Owner');
    const foreign = await ask(w.groupA, { project: w.otherProject, subject: 'Anything at all' });
    expect([foreign.status, code(foreign)]).toEqual([422, 'TREE_PROJECT_INVALID']);
    const unknown = await call(w.ownerTok, 'POST', room(w.groupA, `/asks/${randomUUID()}/settle`), {
      state: 'expired',
    });
    expect([unknown.status, code(unknown)]).toEqual([404, 'TREE_ASK_UNKNOWN']);
  });

  it('refuses a room its caller is not in', async () => {
    const r = await call(w.memberTok, 'POST', room(w.dm, '/asks'), {
      person: w.ownerId,
      subject: 'Nothing the member may reach',
      statement: 'A question in a room the member is not in',
    });
    expect(r.status).toBe(403);
  });
});

describe('asks in a room two projects share (FB-1418)', () => {
  it('FB-1418: in a room two projects share, one project ask never refuses another, and a different matter opens its own point', async () => {
    const [handle] = (await db.execute(
      sql`SELECT user_id FROM conversation_participants WHERE conversation_id = ${w.groupA}::uuid AND kind = 'handle'`,
    )) as unknown as { user_id: string }[];
    const [shared] = await db
      .insert(conversations)
      .values({ adapter: 'rocketchat', externalId: `rc-${randomUUID()}`, shape: 'group' })
      .returning({ id: conversations.id });
    const rid = shared?.id ?? '';
    const second = (await createTestUser({ kind: 'agent' })).id;
    for (const [projectId, userId] of [
      [w.project, handle?.user_id ?? ''],
      [w.otherProject, second],
    ] as const) {
      await db
        .insert(conversationParticipants)
        .values({ conversationId: rid, kind: 'handle', userId, projectId, label: 'agent' });
    }
    await db
      .insert(conversationParticipants)
      .values({ conversationId: rid, kind: 'person', userId: w.ownerId, label: 'Owner' });
    await say(rid, { userId: w.ownerId }, 'two projects share this room');
    const asked = (project: string, subject: string, over: Record<string, unknown> = {}) =>
      call(w.ownerTok, 'POST', room(rid, '/asks'), {
        person: w.ownerId,
        subject,
        statement: `Asking about ${subject}`,
        project,
        ...over,
      });
    const a = await asked(w.project, 'Invoice template for March');
    expect(a.status, detail(a)).toBe(201);
    const b = await asked(w.otherProject, 'Courier for the April returns');
    expect(b.status, detail(b)).toBe(201);
    expect(b.body.node).toEqual(expect.any(String));
    expect(b.body.node).not.toBe(a.body.node);

    const named = await asked(w.project, 'Logo colour for the banner');
    expect([named.status, code(named)]).toEqual([409, 'TREE_ASK_OUTSTANDING']);
    expect(detail(named)).toContain(a.body.id as string);
    expect(detail(named)).toContain('in this project');
    expect(detail(named)).toContain('opensPoint: true');
    // ISS-2288 c114: the refusal names the read that shows its own project's ask
    expect(detail(named)).toContain(`GET /api/conversations/${rid}/tree/asks lists it`);
    // ISS-2288 c51: naming the point that holds the other project's ask is no refusal either
    const onPoint = await asked(w.otherProject, 'Courier for the May returns', {
      node: a.body.node,
    });
    expect(onPoint.status, `red: ${detail(onPoint)}`).toBe(201);
    const opened = await asked(w.project, 'Logo colour for the banner', { opensPoint: true });
    expect(opened.status, detail(opened)).toBe(201);
    expect(opened.body.node).not.toBe(a.body.node);
    const same = await asked(w.project, 'invoice template for march', { opensPoint: true });
    expect([same.status, code(same)]).toEqual([409, 'TREE_ASK_OUTSTANDING']);
    expect(detail(same)).toContain(a.body.id as string);
  });
});

describe('the effective-decisions ledger (BC-6)', () => {
  let node = '';
  let first = '';
  let tuesday = '';
  const decide = (conv: string, tok: string, body: Record<string, unknown>) =>
    call(tok, 'POST', room(conv, '/decisions'), body);

  it('records a decision on the messages its person wrote and marks the point decided', async () => {
    const said = await say(
      w.groupA,
      { userId: w.ownerId },
      'We ship on Fridays only, no exceptions',
    );
    const placed = await call(w.ownerTok, 'POST', room(w.groupA, '/place'), {
      message: said,
      acts: [{ act: 'open', kind: 'proposal', statement: 'Shipping happens on one weekday only' }],
    });
    node = nodeOf(placed).id as string;
    const r = await decide(w.groupA, w.ownerTok, {
      decidedBy: w.ownerId,
      subject: 'Shipping day',
      statement: 'Orders ship on Fridays and on no other day',
      evidence: [said],
      node,
    });
    expect(r.status, detail(r)).toBe(201);
    first = r.body.id as string;
    expect(r.body).toMatchObject({ state: 'effective', already: false, replaced: null, node });
    const nodes = await call(w.ownerTok, 'GET', `${room(w.groupA, '/nodes')}?state=decided`);
    expect((nodes.body.nodes as Doc[]).map((n) => n.id)).toContain(node);
  });

  it('answers the same decision again without writing', async () => {
    const [evidence] = (
      (await db.execute(
        sql`SELECT evidence FROM conversation_decisions WHERE id = ${first}`,
      )) as unknown as { evidence: string[] }[]
    )[0]?.evidence ?? [''];
    const r = await decide(w.groupA, w.ownerTok, {
      decidedBy: w.ownerId,
      subject: 'shipping day',
      statement: 'Orders ship on Fridays and on no other day',
      evidence: [evidence],
    });
    expect([r.status, r.body.already, r.body.id]).toEqual([200, true, first]);
  });

  it('holds against a later message: the point takes no update, close or contradicting reparent act', async () => {
    const later = await say(w.groupA, { userId: w.memberId }, 'Actually we ship on Mondays now');
    for (const act of [
      { act: 'update', node, statement: 'Shipping moved to Mondays by a later message' },
      { act: 'close', node, state: 'dropped' },
    ]) {
      const r = await call(w.memberTok, 'POST', room(w.groupA, '/place'), {
        message: later,
        acts: [act],
      });
      expect([r.status, code(r)]).toEqual([409, 'TREE_DECISION_HOLDS']);
      expect(detail(r)).toContain(first);
    }
    // a detail still joins it
    const attach = await call(w.memberTok, 'POST', room(w.groupA, '/place'), {
      message: later,
      acts: [{ act: 'attach', node, kind: 'fact', statement: 'A member said Mondays instead' }],
    });
    expect(attach.status, detail(attach)).toBe(201);
  });

  it('is replaced only by a new decision of the right person', async () => {
    const memberSaid = await say(
      w.groupA,
      { userId: w.memberId },
      'Mondays from now on, I decided',
    );
    const refused = await decide(w.groupA, w.memberTok, {
      decidedBy: w.memberId,
      subject: 'Shipping day',
      statement: 'Orders ship on Mondays from now on',
      evidence: [memberSaid],
      replaces: first,
    });
    expect([refused.status, code(refused)]).toEqual([403, 'TREE_DECISION_NOT_YOURS']);
    expect(detail(refused)).toContain(first);
    const [standing] = (await db.execute(
      sql`SELECT state FROM conversation_decisions WHERE id = ${first}`,
    )) as unknown as { state: string }[];
    expect(standing?.state).toBe('effective');

    const ownerSaid = await say(
      w.groupA,
      { userId: w.ownerId },
      'Change of plan: Tuesdays instead',
    );
    const replaced = await decide(w.groupA, w.ownerTok, {
      decidedBy: w.ownerId,
      subject: 'Shipping day',
      statement: 'Orders ship on Tuesdays instead',
      evidence: [ownerSaid],
      replaces: first,
    });
    expect(replaced.status, detail(replaced)).toBe(201);
    expect(replaced.body).toMatchObject({ replaced: first, state: 'effective', node });
    tuesday = replaced.body.id as string;
    const [old] = (await db.execute(
      sql`SELECT state, superseded_by AS by FROM conversation_decisions WHERE id = ${first}`,
    )) as unknown as { state: string; by: string }[];
    expect(old).toMatchObject({ state: 'superseded', by: replaced.body.id });
    const list = await call(w.ownerTok, 'GET', room(w.groupA, '/decisions'));
    expect((list.body.decisions as Doc[]).filter((d) => d.subject === 'Shipping day')).toHaveLength(
      1,
    );
  });

  it('is replaced by a project administrator, who is not the one who decided', async () => {
    const memberSaid = await say(
      w.groupA,
      { userId: w.memberId },
      'We settle on Wednesdays, said the member',
    );
    const adminSaid = await say(
      w.groupA,
      { userId: w.ownerId },
      'As the owner I decide: Thursdays',
    );
    const viaMember = await decide(w.groupA, w.memberTok, {
      decidedBy: w.memberId,
      subject: 'Shipping day',
      statement: 'Wednesdays',
      evidence: [memberSaid],
      replaces: tuesday,
    });
    expect(code(viaMember)).toBe('TREE_DECISION_NOT_YOURS');
    const viaOwner = await decide(w.groupA, w.ownerTok, {
      decidedBy: w.ownerId,
      subject: 'Shipping day',
      statement: 'Orders ship on Thursdays',
      evidence: [adminSaid],
      replaces: tuesday,
    });
    expect(viaOwner.status, detail(viaOwner)).toBe(201);
  });

  it("refuses evidence another person wrote, the agent's reply, and an unknown message", async () => {
    const ownerSaid = await say(w.groupA, { userId: w.ownerId }, 'Free shipping over a hundred');
    const agentSaid = await say(
      w.groupA,
      { userId: w.ownerId },
      'The agent said free shipping',
      'assistant',
    );
    for (const evidence of [ownerSaid, agentSaid, randomUUID()]) {
      const r = await decide(w.groupA, w.memberTok, {
        decidedBy: w.memberId,
        subject: 'Free shipping threshold',
        statement: 'Free shipping starts at a hundred',
        evidence: [evidence],
      });
      expect([r.status, code(r)]).toEqual([422, 'TREE_DECISION_EVIDENCE_INVALID']);
    }
  });

  it('refuses a decision whose statement is the message it stands on', async () => {
    const said = await say(
      w.groupA,
      { userId: w.ownerId },
      'Returns are accepted within thirty days',
    );
    const r = await decide(w.groupA, w.ownerTok, {
      decidedBy: w.ownerId,
      subject: 'Return window',
      statement: 'Returns are accepted within thirty days',
      evidence: [said],
    });
    expect([r.status, code(r)]).toEqual([422, 'TREE_STATEMENT_COPIES_MESSAGE']);
  });

  it('does not let the database hold two effective decisions of one subject', async () => {
    await refusedByDb(
      db.execute(sql`
        INSERT INTO conversation_decisions (conversation_id, project_id, scope, scope_key, subject, subject_key,
          statement, decided_by_key, evidence, source_message_id, said_at, visibility)
        SELECT conversation_id, project_id, scope, scope_key, subject, subject_key, 'a second one',
               decided_by_key, evidence, source_message_id, said_at, visibility
          FROM conversation_decisions WHERE state = 'effective' LIMIT 1
      `),
      /conversation_decisions_effective_uq/,
    );
  });
});

describe('a branch read past the list cap (ISS-2288)', () => {
  it('reads the newest decision and the newest child point where more than 100 stand', async () => {
    const said = await say(w.groupA, { userId: w.ownerId }, 'where do the archive exports go');
    const placed = await call(w.ownerTok, 'POST', room(w.groupA, '/asks'), {
      person: w.memberId,
      subject: 'Where the archive exports go',
      statement: 'Asking where the archive exports go',
    });
    expect(placed.status, detail(placed)).toBe(201);
    const node = String(placed.body.node);
    await db.execute(sql`
      INSERT INTO conversation_decisions (conversation_id, project_id, scope_key, subject, subject_key, statement,
                                          decided_by_key, decided_by_user_id, evidence, source_message_id, said_at, visibility, created_at)
      SELECT ${w.groupA}::uuid, ${w.project}::uuid, 'project', 'branch cap ' || g, 'branch cap ' || g, 'decided ' || g,
             'user:' || ${w.ownerId}::text, ${w.ownerId}::uuid, ARRAY[${said}::uuid], ${said}::uuid, now(), 'group',
             now() - ((200 - g) * interval '1 second')
        FROM generate_series(1, 101) g`);
    await db.execute(sql`
      INSERT INTO conversation_nodes (conversation_id, project_id, parent_id, kind, state, statement, visibility, born_message_id, created_at)
      SELECT n.conversation_id, n.project_id, n.id, n.kind, 'open', 'detail ' || g, n.visibility, n.born_message_id,
             now() - ((200 - g) * interval '1 second')
        FROM conversation_nodes n, generate_series(1, 101) g WHERE n.id = ${node}::uuid`);
    const read = await call(w.ownerTok, 'GET', `${room(w.groupA, '/branch')}?node=${node}`);
    expect(read.status, detail(read)).toBe(200);
    const statements = (read.body.decisions as { statement: string }[]).map((d) => d.statement);
    expect(statements, 'the 101st, newest, decision').toContain('decided 101');
    const details = (read.body.details as { statement: string }[]).map((d) => d.statement);
    expect(details, 'the 101st, newest, child point').toContain('detail 101');
  });
});
