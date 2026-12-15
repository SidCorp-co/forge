// @direct-test-of packages/core/src/execution-ports-cases.ts
// @direct-test-of packages/core/src/support/work-order-act.ts
// @direct-test-of packages/core/src/support/work-order-store.ts
// @direct-test-of packages/core/src/support/work-order-routes.ts
// @direct-test-of packages/core/src/masters/owed-work-orders.ts
// @direct-test-of packages/core/src/support/room-session-watch.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

import { casesOwedPorts } from '../../src/execution-ports-cases.js';
import { workOrdersLine } from '../../src/masters/owed-work-orders.js';
import { unansweredMessages } from '../../src/support/room-session-watch.js';
import { claimWorkOrder, workOrdersOwed } from '../../src/support/work-order-store.js';
import { api } from '../helpers/api.js';
import { createTestIssue, createTestUser, rows } from '../helpers/factories.js';
import { refusalCodes, SupportWorld } from '../helpers/support-world.js';

// ISS-1785 (REQ-128 BC-1/BC-2): a room agent orders work of its project's hands; the order is kept in a
// ledger against the member's message, claimed under a lease, resumed by a replacement when the lease
// lapses, and settled by a result that reaches the agent as its next turn.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const w = new SupportWorld();
let roomId = '';
let slug = '';
let issueKey = '';
let issueId = '';
let otherUser = '';
const delegation = { acts: ['fix_and_land', 'land'], note: 'owner: fix and ship to dev from here' };

beforeAll(async () => {
  await w.start();
  await w.bind();
  [{ slug } = { slug: '' }] = await rows<{ slug: string }>(
    sql`SELECT slug FROM projects WHERE id = ${w.projectId}::uuid`,
  );
  roomId = String((await w.rooms())[0]?.id);
  const put = await w.retarget({
    support: { readers: 'team', product: 'Catalog, the shop back office' },
    roomSession: { projects: [slug] },
  });
  expect(put.status, JSON.stringify(put.body)).toBeLessThan(300);
  await w.settleWarm();
  const issue = await createTestIssue(w.projectId, w.ownerId, 1785, {
    status: 'open',
    createdAt: new Date(),
  });
  issueKey = issue.key;
  issueId = issue.id;
  otherUser = (await createTestUser({ kind: 'agent' })).id;
}, 120_000);

afterAll(() => w.stop());

type Answer = Record<string, unknown>;
const orders = () =>
  rows<{ id: string; status: string; attempts: number; claimed_by: string | null }>(
    sql`SELECT id, status, attempts, claimed_by FROM support_work_orders WHERE project_id = ${w.projectId}::uuid ORDER BY created_at`,
  );
const door = (order: string, verb: string) =>
  `/api/projects/${w.projectId}/support/work-orders/${order}/${verb}`;
const at = (min: number) => new Date(Date.now() + min * 60_000);

let thread = '';

describe('a room agent orders work only where its binding delegates it', () => {
  const answers: Answer[] = [];

  it('refuses an order with no delegation naming who grants it, and the case it advises opens', async () => {
    let armed = true;
    w.box.turnEnd = 'completed';
    w.box.failWith = null;
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from === 'forge' || !armed) continue;
        armed = false;
        answers.push(
          await act({
            action: 'work_order',
            project: slug,
            thread: m.thread,
            message: m.message,
            work: 'Fix the export that drops the size column, push it, reach dev.',
          }),
          // the call the refusal advises
          await act({
            action: 'case_say',
            title: 'Fix the export size column',
            body: 'A member asks for the fix and a dev deploy; this room holds no delegation.',
            thread: m.thread,
            waitOn: { role: 'master' },
          }),
        );
      }
    };
    thread = await w.chat.say(w.chat.alice, 'Please fix the export and ship it to dev.');
    await expect.poll(() => answers.length, { timeout: 30_000 }).toBe(2);
    expect(refusalCodes(answers[0])).toContain('SUPPORT_DELEGATION_NOT_GRANTED');
    expect(JSON.stringify(answers[0])).toContain('support.case_say');
    expect(JSON.stringify(answers[0])).toContain('To delegate it');
    expect(refusalCodes(answers[1])).toEqual([]);
    expect(await orders()).toEqual([]);
  });

  it('files once per member message, refuses a message it was not handed and a project it does not serve, and writes the order on its issue', async () => {
    const saved = await w.retarget({ roomSession: { projects: [slug], delegation } });
    expect(saved.status, JSON.stringify(saved.body)).toBeLessThan(300);
    await w.settleWarm();
    const got: Answer[] = [];
    let armed = true;
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from === 'forge' || !armed) continue;
        armed = false;
        const base = {
          action: 'work_order',
          thread: m.thread,
          message: m.message,
          work: 'Fix the export that drops the size column, push it, reach dev.',
        };
        got.push(
          await act({ ...base, project: slug, issue: issueKey }),
          await act({ ...base, project: slug, issue: issueKey }),
          await act({ ...base, project: slug, message: 'not-a-handed-message' }),
          await act({ ...base, project: 'not-served-slug' }),
        );
      }
    };
    thread = await w.chat.say(w.chat.alice, 'Fix the export and ship it to dev, please.');
    await expect.poll(() => got.length, { timeout: 30_000 }).toBe(4);
    expect(got[0]).toMatchObject({ status: 'filed', already: false });
    expect(got[1]).toMatchObject({ already: true, order: got[0]?.order });
    expect(refusalCodes(got[2])).toContain('OPS_ASKER_MESSAGE_UNKNOWN');
    expect(refusalCodes(got[3])).toContain('SUPPORT_MASTER_ASK_NOT_SERVED');
    expect(await orders()).toHaveLength(1);
    const [seen] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM activity_log WHERE issue_id = ${issueId}::uuid AND action = 'delegated_act' AND payload->>'act' = 'fix_and_land'`,
    );
    expect(seen?.n).toBe(1);
  });

  it('owes the order to the project’s hands, and its message is no fault of the session while it is open', async () => {
    const owed = await workOrdersOwed(w.projectId);
    expect(owed.map((o) => o.thread)).toEqual([thread]);
    // the master's owed list carries it, told apart from a question by `order`
    const asks = (await casesOwedPorts.roomAsksOwed?.(w.projectId)) ?? [];
    expect(asks.filter((x) => x.order).map((x) => x.thread)).toEqual([thread]);
    expect(
      workOrdersLine(
        owed.map((o) => ({
          id: o.id,
          rid: o.rid,
          thread: o.thread,
          question: o.work,
          sinceMs: o.sinceMs,
          order: { resumed: o.resumed, issueId: o.issueId },
        })),
      ),
    ).toContain('claim');
    // far past the room's wait: an unanswered message would read as a fault, an open order does not
    expect((await unansweredMessages(roomId, 10, at(120))).map((u) => u.thread)).not.toContain(
      thread,
    );
    const listed = await api(w.owner, 'GET', `/api/projects/${w.projectId}/support/work-orders`);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(JSON.stringify(listed.body)).toContain(thread);
  });

  it('is claimed under a lease, held against another account, and resumed from its checkpoint once the lease lapses, with no word from the member', async () => {
    const [order] = await orders();
    const id = String(order?.id);
    // a result before any claim is refused by name, naming the claim door
    const early = await api(w.owner, 'POST', door(id, 'result'), {
      status: 'done',
      facts: 'Done.',
    });
    expect(refusalCodes(early.body)).toContain('SUPPORT_WORK_ORDER_NOT_OPEN');
    expect(JSON.stringify(early.body)).toContain('/claim');
    const claimed = await api(w.owner, 'POST', door(id, 'claim'), {});
    expect(claimed.status, JSON.stringify(claimed.body)).toBe(200);
    expect(claimed.body).toMatchObject({ attempts: 1, resumed: false, thread });
    expect(String(claimed.body.memberSaid)).toContain('Fix the export');
    const noted = await api(w.owner, 'POST', door(id, 'checkpoint'), {
      note: 'fix written, gate running',
    });
    expect(noted.status, JSON.stringify(noted.body)).toBe(200);
    // another account is refused while the lease stands, naming when it frees
    const held = await claimWorkOrder(w.projectId, id, otherUser, async () => 'rid');
    expect(held.ok ? [] : held.refusals.map((r) => r.code)).toEqual(['SUPPORT_WORK_ORDER_HELD']);
    expect(await workOrdersOwed(w.projectId)).toEqual([]);
    // the holder's pane is replaced and its lease lapses: the order is owed again, as a resume
    await rows(
      sql`UPDATE support_work_orders SET lease_until = now() - interval '1 minute' WHERE id = ${id}::uuid`,
    );
    const owed = await workOrdersOwed(w.projectId);
    expect(owed.map((o) => [o.id, o.resumed])).toEqual([[id, true]]);
    expect(
      workOrdersLine(
        owed.map((o) => ({
          id: o.id,
          rid: o.rid,
          thread: o.thread,
          question: o.work,
          sinceMs: o.sinceMs,
          order: { resumed: o.resumed, issueId: o.issueId },
        })),
      ),
    ).toContain('resume');
    const took = await claimWorkOrder(w.projectId, id, otherUser, async () => 'rid');
    expect(took.ok && took.value).toMatchObject({
      resumed: true,
      attempts: 2,
      checkpoint: 'fix written, gate running',
      thread,
    });
    expect(took.ok && took.value.memberSaid).toContain('Fix the export');
    // the first holder no longer holds it: its result is refused by name, the order stays open
    const stale = await api(w.owner, 'POST', door(id, 'result'), {
      status: 'done',
      facts: 'Done.',
    });
    expect(refusalCodes(stale.body)).toContain('SUPPORT_WORK_ORDER_HELD');
    expect((await orders())[0]?.status).toBe('claimed');
    await rows(
      sql`UPDATE support_work_orders SET lease_until = now() - interval '1 minute' WHERE id = ${id}::uuid`,
    );
  });
});

describe('a room agent’s order settles and ends with its delegation', () => {
  it('settles with a result that reaches the agent as its next turn, written on the issue, and takes no second result', async () => {
    const [order] = await orders();
    const id = String(order?.id);
    const told: string[] = [];
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from !== 'forge' || m.thread !== thread) continue;
        told.push(m.text);
        await act({
          action: 'reply',
          thread,
          text: 'The fix is live on dev; the export keeps the size column now.',
        });
      }
    };
    const claimed = await api(w.owner, 'POST', door(id, 'claim'), {});
    expect(claimed.status, JSON.stringify(claimed.body)).toBe(200);
    expect(claimed.body).toMatchObject({ resumed: true, attempts: 3 });
    const bad = await api(w.owner, 'POST', door(id, 'result'), { status: 'finished', facts: 'x' });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    const res = await api(w.owner, 'POST', door(id, 'result'), {
      status: 'done',
      facts: 'The fix is pushed and dev serves it; the size column is kept.',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ status: 'done' });
    await expect.poll(() => told.length, { timeout: 30_000 }).toBeGreaterThan(0);
    expect(told.join(' ')).toContain('size column is kept');
    expect(told.join(' ')).toContain(id);
    await w.untilLines((ls) =>
      ls.some((l) => l.tmid === thread && /export keeps the size column/.test(l.text)),
    );
    expect((await orders())[0]?.status).toBe('done');
    expect(await workOrdersOwed(w.projectId)).toEqual([]);
    const [seen] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM activity_log WHERE issue_id = ${issueId}::uuid AND action = 'work_order_result'`,
    );
    expect(seen?.n).toBe(1);
    const again = await api(w.owner, 'POST', door(id, 'result'), {
      status: 'done',
      facts: 'Again.',
    });
    expect(refusalCodes(again.body)).toContain('SUPPORT_WORK_ORDER_NOT_OPEN');
  });

  it('refuses an order once the delegation is dropped, at the very next act', async () => {
    const dropped = await w.retarget({ roomSession: { projects: [slug] } });
    expect(dropped.status, JSON.stringify(dropped.body)).toBeLessThan(300);
    await w.settleWarm();
    const got: Answer[] = [];
    let armed = true;
    w.box.model = async (turn, act) => {
      for (const m of turn.messages) {
        if (m.from === 'forge' || !armed) continue;
        armed = false;
        got.push(
          await act({
            action: 'work_order',
            project: slug,
            thread: m.thread,
            message: m.message,
            work: 'Fix the import that loses rows, push it, reach dev.',
          }),
        );
      }
    };
    await w.chat.say(w.chat.alice, 'And fix the import too.');
    await expect.poll(() => got.length, { timeout: 30_000 }).toBe(1);
    expect(refusalCodes(got[0])).toContain('SUPPORT_DELEGATION_NOT_GRANTED');
    expect(await orders()).toHaveLength(1);
  });
});
