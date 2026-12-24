// When a machine's infra agent last made its pass (ISS-1225 c7). The agent holds no machine identity
// in a poll: each pass lists the project's approved commands (`?state=approved&limit=100`, no machine,
// no page) under its own agent credential, so that listing is its heartbeat for the machines the
// project is responsible for. A person's or a master's read of the history names a machine or a page
// and does not count.

import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { servers } from '../db/schema-servers.js';

/** A pass is not written twice inside this; the agent polls every few seconds. */
export const HEARTBEAT_MIN_GAP_MS = 10_000;

/** Whether a list of the project's commands is the agent's pass, by its shape and who asked. */
export function isAgentPass(
  query: { server?: string | undefined; state?: string | undefined; before?: string | undefined },
  agency: 'human' | 'agent',
): boolean {
  return agency === 'agent' && query.state === 'approved' && !query.server && !query.before;
}

/** Stamps the project's machines with this pass; a stamp younger than the gap is left as it is. */
export async function recordAgentPass(projectId: string, now: Date = new Date()): Promise<number> {
  const stale = new Date(now.getTime() - HEARTBEAT_MIN_GAP_MS);
  const rows = await db
    .update(servers)
    .set({ agentSeenAt: now })
    .where(
      and(
        eq(servers.projectId, projectId),
        sql`(${servers.agentSeenAt} IS NULL OR ${servers.agentSeenAt} < ${stale.toISOString()}::timestamptz)`,
      ),
    )
    .returning({ id: servers.id });
  return rows.length;
}
