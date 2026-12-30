// The project's master marks a parked or a draft issue user-visible or not from its box (ISS-2325 c3,
// FB-1648; ISS-2283 c132, FB-1664): it names its own session, `run: "master"` or its session id, with no
// run declared over the issue; a building run holding it is still refused by its lease.

import { MASTER_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { PARK_STATUSES } from '@forge/contracts/issue-machine';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import type { IssueStatus } from '../db/schema.js';
import { terminalSessionList } from './issue-lease.js';

/** The word a master sends as `run` to name its own live session on the box it calls from. */
export const MASTER_RUN = 'master';

/** The project's live master session on `box`, or null where the box holds none. */
export async function masterSessionOn(box: string, projectId: string): Promise<string | null> {
  const [row] = (await db.execute(sql`
    SELECT id FROM agent_sessions
     WHERE device_id = ${box} AND project_id = ${projectId} AND kind = ${MASTER_SESSION_KIND}
       AND status NOT IN (${terminalSessionList})
     ORDER BY created_at DESC LIMIT 1`)) as unknown as Array<{ id: string }>;
  return row?.id ?? null;
}

/** Whether `session` is a master session of the project. */
export async function isMasterSession(session: string, projectId: string): Promise<boolean> {
  const [row] = (await db.execute(sql`
    SELECT 1 AS one FROM agent_sessions
     WHERE id = ${session} AND project_id = ${projectId} AND kind = ${MASTER_SESSION_KIND}`)) as unknown as Array<{
    one: number;
  }>;
  return row !== undefined;
}

/** Whether the issue stands parked (`needs_info`, `on_hold`) or at `draft`: what the master marks as its own session. */
export async function marksAsMaster(issueId: string): Promise<boolean> {
  const [row] = (await db.execute(
    sql`SELECT status FROM issues WHERE id = ${issueId}`,
  )) as unknown as Array<{ status: IssueStatus }>;
  return row !== undefined && (row.status === 'draft' || PARK_STATUSES.includes(row.status));
}
