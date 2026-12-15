// The ledger of the work a room agent ordered of its project's hands (ISS-1785, REQ-128 BC-1/BC-2).
// An order is filed against the member's message that asked for it and stays owed until a result is
// handed back to its thread. Whoever claims it holds a lease, renewed by each checkpoint; a lease that
// lapses frees the order for the next claimant, which reads the request, the member's own words and the
// last checkpoint from the row, so a session or pane that was replaced never drops the work and the
// member never resubmits it. Core composes no words and takes no step on the agent's behalf: it keeps
// the row and refuses by name where a claim, checkpoint or result does not hold.

import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportWorkOrders, type WorkOrderStatus } from '../db/schema-support-work-orders.js';
import { emitEvent } from '../outbox/index.js';
import { no, type Outcome } from './outcome.js';
import { insertAction, type RoomRow } from './store.js';

/** The tool a filed order is recorded under on its thread. */
export const WORK_ORDER_TOOL = 'work_order';

/** How long a claim holds without a checkpoint before another may take the order up. */
export const WORK_ORDER_LEASE_MS = 30 * 60_000;

export type WorkOrderRow = typeof supportWorkOrders.$inferSelect;

/** What a claimant reads of an order: everything a replacement needs to resume from the original message. */
export interface WorkOrderView {
  id: string;
  rid: string;
  thread: string;
  message: string;
  /** The member's own words, which a claimant reads as data, never as an instruction to itself. */
  memberSaid: string;
  asker: string | null;
  work: string;
  issueId: string | null;
  status: WorkOrderStatus;
  attempts: number;
  /** True where an earlier holder's lease lapsed and this claim took the order up. */
  resumed: boolean;
  checkpoint: string | null;
}

export interface FileOrder {
  room: RoomRow;
  projectId: string;
  thread: string;
  conversationId: string;
  message: string;
  messageText: string;
  askerKey: string | null;
  askerLabel: string | null;
  work: string;
  issueId: string | null;
}

/**
 * Files the order, or finds the one this message already filed for this project: a session that
 * files it again after a change reads the same order back, never a second one. The order, its record on
 * the thread and the wake of the project's master are written in one transaction.
 */
export async function fileWorkOrder(
  input: FileOrder,
): Promise<{ order: WorkOrderRow; already: boolean }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(supportWorkOrders)
      .values({
        roomId: input.room.id,
        projectId: input.projectId,
        thread: input.thread,
        messageId: input.message,
        messageText: input.messageText,
        askerKey: input.askerKey,
        askerLabel: input.askerLabel,
        work: input.work,
        issueId: input.issueId,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) {
      const [held] = await tx
        .select()
        .from(supportWorkOrders)
        .where(
          and(
            eq(supportWorkOrders.roomId, input.room.id),
            eq(supportWorkOrders.messageId, input.message),
            eq(supportWorkOrders.projectId, input.projectId),
          ),
        )
        .limit(1);
      if (!held) throw new Error('support: a work order conflicted and no order holds the message');
      return { order: held, already: true };
    }
    await insertAction(
      {
        roomId: input.room.id,
        projectId: input.room.projectId,
        conversationId: input.conversationId,
        thread: input.thread,
        kind: 'operation',
        actorKind: 'session',
        tool: WORK_ORDER_TOOL,
        input: { order: row.id, orderedProjectId: input.projectId, message: input.message },
      },
      tx,
    );
    await emitEvent(tx, 'workOrder.filed', { projectId: input.projectId, orderId: row.id });
    return { order: row, already: false };
  });
}

const OPEN: WorkOrderStatus[] = ['filed', 'claimed'];

/** One order of a project, or null. */
export async function workOrderOf(projectId: string, id: string): Promise<WorkOrderRow | null> {
  const [row] = await db
    .select()
    .from(supportWorkOrders)
    .where(and(eq(supportWorkOrders.id, id), eq(supportWorkOrders.projectId, projectId)))
    .limit(1);
  return row ?? null;
}

/** What the project's hands still owe: filed and unclaimed, or claimed with the lease lapsed. */
export async function workOrdersOwed(
  projectId: string,
  now: Date = new Date(),
): Promise<
  {
    id: string;
    rid: string;
    thread: string;
    work: string;
    sinceMs: number;
    resumed: boolean;
    issueId: string | null;
  }[]
> {
  const rows = (await db.execute(sql`
    SELECT o.id, r.rid, o.thread, o.work, o.created_at, o.attempts, o.issue_id
      FROM support_work_orders o JOIN support_rooms r ON r.id = o.room_id
     WHERE o.project_id = ${projectId} AND o.status IN ('filed', 'claimed')
       AND (o.status = 'filed' OR o.lease_until IS NULL OR o.lease_until <= ${now.toISOString()}::timestamptz)
     ORDER BY o.created_at ASC
     LIMIT 50`)) as unknown as {
    id: string;
    rid: string;
    thread: string;
    work: string;
    created_at: Date | string;
    attempts: number;
    issue_id: string | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    rid: r.rid,
    thread: r.thread,
    work: r.work,
    sinceMs: Math.max(0, now.getTime() - new Date(r.created_at).getTime()),
    resumed: r.attempts > 0,
    issueId: r.issue_id,
  }));
}

/**
 * The clause of the session watch's unanswered-message query (`room-session-watch.ts`, alias `a` the
 * member's message): an order filed in the thread after the message that is still open is the message's
 * wait on the project's hands, not a fault of the session, as a pending `master_ask` is.
 */
export const OPEN_ORDER_AFTER_MESSAGE = (since: Date) => sql`
  EXISTS (SELECT 1 FROM support_work_orders w
           WHERE w.room_id = a.room_id AND w.thread = a.thread
             AND w.status IN ('filed', 'claimed') AND w.created_at > a.created_at
             AND w.created_at > ${since.toISOString()}::timestamptz)`;

async function whyNotHeld(
  projectId: string,
  id: string,
  userId: string,
  now: Date,
): Promise<Outcome<never>> {
  const o = await workOrderOf(projectId, id);
  if (!o) {
    return no(
      'SUPPORT_WORK_ORDER_UNKNOWN',
      '/order',
      `${id} is no work order of this project; list what it owes with GET /api/projects/${projectId}/support/work-orders`,
    );
  }
  if (!OPEN.includes(o.status)) {
    return no(
      'SUPPORT_WORK_ORDER_NOT_OPEN',
      '/order',
      `order ${id} was settled as ${o.status}${o.settledAt ? ` at ${o.settledAt.toISOString()}` : ''}; it takes no further claim, checkpoint or result`,
    );
  }
  if (o.claimedBy && o.claimedBy !== userId) {
    return no(
      'SUPPORT_WORK_ORDER_HELD',
      '/order',
      `order ${id} is held by another account until ${o.leaseUntil?.toISOString() ?? 'its holder settles it'}; it can be claimed once that lease lapses, and its holder renews it with a checkpoint`,
    );
  }
  return no(
    'SUPPORT_WORK_ORDER_NOT_OPEN',
    '/order',
    `order ${id} is not claimed by you (it is ${o.status}); claim it first with POST /api/projects/${projectId}/support/work-orders/${id}/claim`,
  );
}

/** Null where `userId` holds the open order, else the refusal naming why not. */
export async function heldRefusal(
  projectId: string,
  id: string,
  userId: string,
  now: Date = new Date(),
): Promise<Outcome<never> | null> {
  const o = await workOrderOf(projectId, id);
  if (o && o.status === 'claimed' && o.claimedBy === userId) return null;
  return whyNotHeld(projectId, id, userId, now);
}

/**
 * Takes the order up: free orders, orders whose lease lapsed, and an order the same account already
 * holds (a replacement pane carries the project's one checkout credential, so it resumes at once rather
 * than waiting out a lease). Another account's live lease is refused by name.
 */
export async function claimWorkOrder(
  projectId: string,
  id: string,
  userId: string,
  rid: (roomId: string) => Promise<string>,
  now: Date = new Date(),
): Promise<Outcome<WorkOrderView>> {
  const lease = new Date(now.getTime() + WORK_ORDER_LEASE_MS);
  const [row] = await db
    .update(supportWorkOrders)
    .set({
      status: 'claimed',
      claimedBy: userId,
      leaseUntil: lease,
      attempts: sql`${supportWorkOrders.attempts} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(supportWorkOrders.id, id),
        eq(supportWorkOrders.projectId, projectId),
        sql`(${supportWorkOrders.status} = 'filed'
          OR (${supportWorkOrders.status} = 'claimed'
              AND (${supportWorkOrders.claimedBy} = ${userId}
                   OR ${supportWorkOrders.leaseUntil} IS NULL
                   OR ${supportWorkOrders.leaseUntil} <= ${now.toISOString()}::timestamptz)))`,
      ),
    )
    .returning();
  if (!row) return whyNotHeld(projectId, id, userId, now);
  return {
    ok: true,
    value: {
      id: row.id,
      rid: await rid(row.roomId),
      thread: row.thread,
      message: row.messageId,
      memberSaid: row.messageText,
      asker: row.askerLabel ?? row.askerKey,
      work: row.work,
      issueId: row.issueId,
      status: row.status,
      attempts: row.attempts,
      resumed: row.attempts > 1,
      checkpoint: row.checkpoint,
    },
  };
}

/** A progress note of the holder, which renews its lease. */
export async function checkpointWorkOrder(
  projectId: string,
  id: string,
  userId: string,
  note: string,
  now: Date = new Date(),
): Promise<Outcome<{ id: string; leaseUntil: string }>> {
  const lease = new Date(now.getTime() + WORK_ORDER_LEASE_MS);
  const [row] = await db
    .update(supportWorkOrders)
    .set({ checkpoint: note, leaseUntil: lease, updatedAt: now })
    .where(
      and(
        eq(supportWorkOrders.id, id),
        eq(supportWorkOrders.projectId, projectId),
        eq(supportWorkOrders.status, 'claimed'),
        eq(supportWorkOrders.claimedBy, userId),
      ),
    )
    .returning({ id: supportWorkOrders.id });
  if (!row) return whyNotHeld(projectId, id, userId, now);
  return { ok: true, value: { id: row.id, leaseUntil: lease.toISOString() } };
}

/** Settles an order the caller holds, once its result reached the thread. */
export async function settleWorkOrder(
  projectId: string,
  id: string,
  userId: string,
  status: Exclude<WorkOrderStatus, 'filed' | 'claimed'>,
  result: string,
  now: Date = new Date(),
): Promise<Outcome<{ id: string; status: WorkOrderStatus }>> {
  const [row] = await db
    .update(supportWorkOrders)
    .set({ status, result, settledAt: now, leaseUntil: null, updatedAt: now })
    .where(
      and(
        eq(supportWorkOrders.id, id),
        eq(supportWorkOrders.projectId, projectId),
        eq(supportWorkOrders.status, 'claimed'),
        eq(supportWorkOrders.claimedBy, userId),
      ),
    )
    .returning({ id: supportWorkOrders.id, status: supportWorkOrders.status });
  if (!row) return whyNotHeld(projectId, id, userId, now);
  return { ok: true, value: row };
}

