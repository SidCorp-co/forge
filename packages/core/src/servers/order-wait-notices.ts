// The people who may approve a waiting server order are told it waits (REQ-160 BC-1, BC-2, ISS-2347;
// FB-1733: two prod exec orders waited 1.5 h on 2026-12-29 and nobody who may approve them knew).
// A minute's timer tells each order's approvers once at once and once more 30 minutes after, then
// never again until it is decided (`notify-only-to-act`); the stamps on the row keep each notice to
// one, and the notice's dedupe key keeps a second core from telling it twice. A notice names what
// waits, who asked and since when, and never the order's params: an argv can carry what nobody
// should read in a bell. A machine naming no approver tells the project's admins to name one.
// The same notice, as a case's ask, reaches them when a case waits on the approver seat (BC-3).

import { and, eq, inArray, isNull, lte } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema-auth.js';
import { serverCommands, servers } from '../db/schema-servers.js';
import { emitNotification, projectAdminUserIds } from '../notifications/index.js';
import { actorFor, can, projectResource } from '../permissions/index.js';

/** How long after the first notice an order still waiting is told once more (BC-2). */
export const ORDER_REMIND_AFTER_MS = 30 * 60_000;

type Row = typeof serverCommands.$inferSelect;
type Notice = 'first' | 'second';

/** The people who may decide the order: its machine's set, each holding servers.approve, never its orderer. */
async function approversOf(row: Pick<Row, 'projectId' | 'serverId' | 'actorId'>) {
  const [machine] = row.serverId
    ? await db
        .select({ approverIds: servers.approverIds })
        .from(servers)
        .where(eq(servers.id, row.serverId))
    : [];
  const set = (machine?.approverIds ?? []).filter((id) => id !== row.actorId);
  if (set.length === 0) return [];
  const people = await db
    .select({ id: users.id, kind: users.kind })
    .from(users)
    .where(inArray(users.id, set));
  const holders: string[] = [];
  for (const p of people) {
    const agency = p.kind === 'agent' ? 'agent' : 'human';
    if (await can(actorFor(p.id, agency), 'servers.approve', projectResource(row.projectId))) {
      holders.push(p.id);
    }
  }
  return holders;
}

async function nameOf(userId: string | null): Promise<string> {
  if (!userId) return 'a removed account';
  const [u] = await db
    .select({ name: users.displayName, email: users.email })
    .from(users)
    .where(eq(users.id, userId));
  return u?.name ?? u?.email ?? 'a removed account';
}

const minute = (at: Date) => `${at.toISOString().slice(0, 16)}Z`;

/** What waits, who asked and since when: the action, service and machine, never the params. */
async function waitLine(row: Row, now: Date): Promise<string> {
  const on = row.serviceName ? `${row.serviceName} on ${row.serverName}` : row.serverName;
  const mins = Math.max(0, Math.round((now.getTime() - row.createdAt.getTime()) / 60_000));
  return `${row.action} on ${on} (${row.environment}), asked by ${await nameOf(row.actorId)}, waiting since ${minute(row.createdAt)} (${mins} min).`;
}

async function tell(row: Row, notice: Notice, now: Date): Promise<void> {
  const approvers = await approversOf(row);
  const none = approvers.length === 0;
  const recipients = none
    ? (await projectAdminUserIds(row.projectId)).filter((id) => id !== row.actorId)
    : approvers;
  if (recipients.length === 0) return;
  const title = none
    ? `Order on ${row.serverName} waits; no approver is named`
    : notice === 'first'
      ? `Order on ${row.serverName} waits for your approval`
      : `Still waiting: order on ${row.serverName} needs your approval`;
  const ask = none
    ? 'Name an approver for this machine, then decide the order.'
    : 'Approve or reject it in Servers.';
  await emitNotification({
    recipients,
    projectId: row.projectId,
    type: 'server_order_waiting',
    title,
    body: `${await waitLine(row, now)} ${ask}`,
    dedupeKey: `server-order-waiting:${row.id}:${notice === 'first' ? 1 : 2}`,
    groupKey: `server-order:${row.id}`,
  });
}

/**
 * Tells every waiting order's approvers that it waits: once where they were never told, and once
 * more where the first notice is 30 minutes old. Answers how many of each it sent.
 */
export async function tellWaitingOrders(
  now: Date = new Date(),
): Promise<{ told: number; reminded: number }> {
  const waiting = eq(serverCommands.state, 'waiting_approval');
  const untold = await db
    .select()
    .from(serverCommands)
    .where(and(waiting, isNull(serverCommands.approversToldAt)));
  for (const row of untold) {
    await tell(row, 'first', now);
    await db
      .update(serverCommands)
      .set({ approversToldAt: now })
      .where(and(eq(serverCommands.id, row.id), isNull(serverCommands.approversToldAt)));
  }
  const due = await db
    .select()
    .from(serverCommands)
    .where(
      and(
        waiting,
        isNull(serverCommands.approversRemindedAt),
        lte(serverCommands.approversToldAt, new Date(now.getTime() - ORDER_REMIND_AFTER_MS)),
      ),
    );
  for (const row of due) {
    await tell(row, 'second', now);
    await db
      .update(serverCommands)
      .set({ approversRemindedAt: now })
      .where(and(eq(serverCommands.id, row.id), isNull(serverCommands.approversRemindedAt)));
  }
  return { told: untold.length, reminded: due.length };
}

/** The case door's reach into an order (`cases/order-port.ts`), handed in at boot. */
export const caseOrderReach = {
  async waitingOrder(projectId: string, orderId: string) {
    const [row] = await db
      .select({ serverName: serverCommands.serverName })
      .from(serverCommands)
      .where(
        and(
          eq(serverCommands.id, orderId),
          eq(serverCommands.projectId, projectId),
          eq(serverCommands.state, 'waiting_approval'),
        ),
      );
    return row ?? null;
  },

  async mayApprove(orderId: string, userId: string) {
    const [row] = await db.select().from(serverCommands).where(eq(serverCommands.id, orderId));
    return row ? (await approversOf({ ...row, actorId: null })).includes(userId) : false;
  },

  async endsOf(orderIds: readonly string[]) {
    const ends = new Map<
      string,
      | { state: 'waiting_approval' }
      | { state: string; approverId: string | null; approverName: string | null }
    >();
    if (orderIds.length === 0) return ends;
    const rows = await db
      .select({
        id: serverCommands.id,
        state: serverCommands.state,
        approverId: serverCommands.approverId,
      })
      .from(serverCommands)
      .where(inArray(serverCommands.id, [...orderIds]));
    for (const r of rows) {
      ends.set(
        r.id,
        r.state === 'waiting_approval'
          ? { state: r.state }
          : {
              state: r.state,
              approverId: r.approverId,
              approverName: r.approverId ? await nameOf(r.approverId) : null,
            },
      );
    }
    return ends;
  },

  async tellApprovers(ask: {
    projectId: string;
    orderId: string;
    caseId: string;
    seq: number;
    title: string;
    message: string;
  }) {
    const [row] = await db.select().from(serverCommands).where(eq(serverCommands.id, ask.orderId));
    if (!row) return;
    const recipients = await approversOf(row);
    if (recipients.length === 0) return;
    await emitNotification({
      recipients,
      projectId: ask.projectId,
      type: 'server_order_waiting',
      title: `A case asks you about the order on ${row.serverName}`,
      body: `${ask.title}: ${ask.message.slice(0, 500)}`,
      dedupeKey: `case-approver:${ask.caseId}:${ask.seq}`,
      groupKey: `server-order:${row.id}`,
    });
  },
};
