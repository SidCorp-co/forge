// One agent runs per project, so its pass stamps every machine that project reaches, shared ones included (ISS-2280).

import { and, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverCommands, serverServices, servers } from '../db/schema-servers.js';

export const HEARTBEAT_MIN_GAP_MS = 10_000;

export function isAgentPass(
  query: { server?: string | undefined; state?: string | undefined; before?: string | undefined },
  agency: 'human' | 'agent',
): boolean {
  return agency === 'agent' && query.state === 'approved' && !query.server && !query.before;
}

const unstamped = (now: Date) =>
  sql`(${servers.agentSeenAt} IS NULL OR ${servers.agentSeenAt} < ${new Date(now.getTime() - HEARTBEAT_MIN_GAP_MS).toISOString()}::timestamptz)`;

export async function recordAgentPass(projectId: string, now: Date = new Date()): Promise<number> {
  const servicedHere = db
    .select({ id: serverServices.serverId })
    .from(serverServices)
    .where(eq(serverServices.projectId, projectId));
  const rows = await db
    .update(servers)
    .set({ agentSeenAt: now })
    .where(
      and(or(eq(servers.projectId, projectId), inArray(servers.id, servicedHere)), unstamped(now)),
    )
    .returning({ id: servers.id });
  return rows.length;
}

export async function recordAgentHold(serverName: string, now: Date = new Date()): Promise<void> {
  await db
    .update(servers)
    .set({ agentSeenAt: now })
    .where(and(eq(servers.name, serverName), unstamped(now)));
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
