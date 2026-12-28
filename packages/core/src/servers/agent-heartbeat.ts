// When a machine's infra agent last showed it holds the machine (ISS-1225 c7, ISS-2280). The agent
// holds no machine identity in a poll: one agent runs per project, and each pass lists that
// project's approved commands (`?state=approved&limit=100`, no machine, no page) under its own agent
// credential. That listing is its heartbeat for every machine the project reaches: those it is
// responsible for and those it runs a service on, since a shared cluster's responsible project
// often has no agent of its own there. A person's or a master's read of the history names a machine
// or a page and does not count. A claim or report of a command on a machine is that machine's proof
// too: only the agent holding it claims there.

import { and, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverCommands, serverServices, servers } from '../db/schema-servers.js';

/** A pass is not written twice inside this; the agent polls every few seconds. */
export const HEARTBEAT_MIN_GAP_MS = 10_000;

/** Whether a list of the project's commands is the agent's pass, by its shape and who asked. */
export function isAgentPass(
  query: { server?: string | undefined; state?: string | undefined; before?: string | undefined },
  agency: 'human' | 'agent',
): boolean {
  return agency === 'agent' && query.state === 'approved' && !query.server && !query.before;
}

const unstamped = (now: Date) =>
  sql`(${servers.agentSeenAt} IS NULL OR ${servers.agentSeenAt} < ${new Date(now.getTime() - HEARTBEAT_MIN_GAP_MS).toISOString()}::timestamptz)`;

/** Stamps every machine the project reaches with this pass; a stamp younger than the gap is left as it is. */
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

/** Stamps the one machine a command was just claimed or reported on. */
export async function recordAgentHold(serverName: string, now: Date = new Date()): Promise<void> {
  await db
    .update(servers)
    .set({ agentSeenAt: now })
    .where(and(eq(servers.name, serverName), unstamped(now)));
}

export type LastClaim = { action: string; state: string; claimedAt: string };

/** The latest command any agent claimed on a machine, whichever project ordered it; null when none ever was. */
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
