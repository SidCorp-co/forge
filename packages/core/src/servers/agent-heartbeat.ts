// A project's agent pass stamps every machine it reaches (ISS-2280), its own machines' holder and its own services (ISS-2417).

import { and, desc, eq, inArray, isNotNull, or, type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { db } from '../db/client.js';
import { serverCommands, serverServices, servers } from '../db/schema-servers.js';

export const HEARTBEAT_MIN_GAP_MS = 10_000;

export function isAgentPass(
  query: { server?: string | undefined; state?: string | undefined; before?: string | undefined },
  agency: 'human' | 'agent',
): boolean {
  return agency === 'agent' && query.state === 'approved' && !query.server && !query.before;
}

const unstamped = (column: AnyPgColumn, now: Date): SQL =>
  sql`(${column} IS NULL OR ${column} < ${new Date(now.getTime() - HEARTBEAT_MIN_GAP_MS).toISOString()}::timestamptz)`;

export async function recordAgentPass(projectId: string, now: Date = new Date()): Promise<number> {
  const servicedHere = db
    .select({ id: serverServices.serverId })
    .from(serverServices)
    .where(eq(serverServices.projectId, projectId));
  const rows = await db
    .update(servers)
    .set({ agentSeenAt: now })
    .where(
      and(
        or(eq(servers.projectId, projectId), inArray(servers.id, servicedHere)),
        unstamped(servers.agentSeenAt, now),
      ),
    )
    .returning({ id: servers.id });
  await db
    .update(servers)
    .set({ holderSeenAt: now })
    .where(and(eq(servers.projectId, projectId), unstamped(servers.holderSeenAt, now)));
  await db
    .update(serverServices)
    .set({ agentSeenAt: now })
    .where(
      and(eq(serverServices.projectId, projectId), unstamped(serverServices.agentSeenAt, now)),
    );
  return rows.length;
}

export async function recordAgentHold(
  order: { serverName: string; serviceName: string | null; projectId: string },
  byProjectId: string,
  now: Date = new Date(),
): Promise<void> {
  await db
    .update(servers)
    .set({ agentSeenAt: now })
    .where(and(eq(servers.name, order.serverName), unstamped(servers.agentSeenAt, now)));
  await db
    .update(servers)
    .set({ holderSeenAt: now })
    .where(
      and(
        eq(servers.name, order.serverName),
        eq(servers.projectId, byProjectId),
        unstamped(servers.holderSeenAt, now),
      ),
    );
  if (!order.serviceName || order.projectId !== byProjectId) return;
  await db
    .update(serverServices)
    .set({ agentSeenAt: now })
    .where(
      and(
        eq(serverServices.name, order.serviceName),
        eq(serverServices.projectId, byProjectId),
        inArray(
          serverServices.serverId,
          db.select({ id: servers.id }).from(servers).where(eq(servers.name, order.serverName)),
        ),
        unstamped(serverServices.agentSeenAt, now),
      ),
    );
}

export type LastClaim = { action: string; state: string; claimedAt: string };

export async function lastClaimOn(serverName: string): Promise<LastClaim | null> {
  const [row] = await db
    .select({
      action: serverCommands.action,
      state: serverCommands.state,
      claimedAt: serverCommands.claimedAt,
    })
    .from(serverCommands)
    .where(and(eq(serverCommands.serverName, serverName), isNotNull(serverCommands.claimedAt)))
    .orderBy(desc(serverCommands.claimedAt))
    .limit(1);
  return row?.claimedAt
    ? { action: row.action, state: row.state, claimedAt: row.claimedAt.toISOString() }
    : null;
}
