// A case about a waiting server order ends with that order (REQ-160 BC-3, ISS-2347): once the order
// is approved, refused or withdrawn (no longer waiting, or its row gone), the case is resolved in the
// approver's name with what became of it. A process timer runs it every minute, so the close follows
// the decision whichever door took it, and a resolved case wakes nobody and is owed by nobody.

import { and, eq, isNotNull, ne } from 'drizzle-orm';
import { db } from '../db/client.js';
import { caseMessages, cases } from '../db/schema-cases.js';
import { lockXact } from '../lib/advisory-lock.js';
import { emitEvent } from '../outbox/index.js';
import { type CaseOrderEnd, caseOrders } from './order-port.js';

/** What the order came to, in the case's own words: approved, refused or withdrawn. */
export function orderOutcome(end: CaseOrderEnd): string | null {
  if (end.state === 'waiting_approval') return null;
  if (end.state === 'gone') return 'The order was withdrawn: it no longer exists.';
  const by = 'approverName' in end && end.approverName ? ` by ${end.approverName}` : '';
  const decided = 'approverId' in end && end.approverId !== null;
  if (decided && end.state === 'rejected') return `The order was refused${by}.`;
  if (decided) return `The order was approved${by}.`;
  return `The order was withdrawn: it reads ${end.state} with no approver's decision.`;
}

/** Resolves every open case whose order no longer waits; answers how many it closed. */
export async function settleOrderCases(now: Date = new Date()): Promise<number> {
  const open = await db
    .select({ id: cases.id, orderId: cases.orderId })
    .from(cases)
    .where(and(isNotNull(cases.orderId), ne(cases.state, 'resolved')));
  if (open.length === 0) return 0;
  const ends = await caseOrders().endsOf([...new Set(open.map((c) => c.orderId as string))]);
  let closed = 0;
  for (const c of open) {
    const end = ends.get(c.orderId as string) ?? { state: 'gone' as const };
    const outcome = orderOutcome(end);
    if (outcome === null) continue;
    const approverId = 'approverId' in end ? end.approverId : null;
    if (await resolveOne(c.id, outcome, approverId, now)) closed += 1;
  }
  return closed;
}

async function resolveOne(
  caseId: string,
  outcome: string,
  approverId: string | null,
  now: Date,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockXact(tx, 'cases', caseId);
    const [row] = await tx
      .select()
      .from(cases)
      .where(and(eq(cases.id, caseId), ne(cases.state, 'resolved')))
      .limit(1);
    if (!row) return false;
    const seq = row.lastSeq + 1;
    await tx.insert(caseMessages).values({
      caseId,
      seq,
      authorRole: 'approver',
      authorProjectId: row.projectId,
      authorUserId: approverId,
      move: 'resolve',
      body: outcome,
    });
    await tx
      .update(cases)
      .set({
        state: 'resolved',
        waitingOnRole: null,
        waitingOnProjectId: null,
        outcome,
        resolvedAt: now,
        followUpAt: null,
        followUpWokenAt: null,
        lastSeq: seq,
        updatedAt: now,
      })
      .where(eq(cases.id, caseId));
    // his Needs-you list reads again where the case had waited on him
    if (row.waitingOnRole === 'owner') {
      await emitEvent(tx, 'decision.settled', {
        projectId: row.projectId,
        act: 'case.answer',
        subject: caseId,
      });
    }
    return true;
  });
}
