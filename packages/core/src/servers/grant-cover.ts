// Which Auto grant, if any, an order runs under (ISS-1847, ISS-2044, REQ-126 BC-24).

import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverAutoGrants } from '../db/schema-servers.js';
import { approverFault } from './approvers.js';
import { grantCovers, grantStateOf } from './rules.js';

/**
 * The Auto grant this order runs under, if there is one: active, covering the ordered service, and
 * made by someone the machine's own approver set still names (a grant made before the set was named,
 * or by someone since taken off it, does not count).
 */
export async function grantFor(
  projectId: string,
  order: { serverId: string; server: string; service: string; environment: string; action: string },
  granteeId: string,
  now: Date,
) {
  const rows = await db
    .select()
    .from(serverAutoGrants)
    .where(
      and(
        eq(serverAutoGrants.projectId, projectId),
        eq(serverAutoGrants.environment, order.environment as 'prod'),
        eq(serverAutoGrants.action, order.action as 'deploy'),
        eq(serverAutoGrants.granteeId, granteeId),
      ),
    )
    .orderBy(desc(serverAutoGrants.expiresAt));
  for (const grant of rows) {
    if (grantStateOf(grant, now) !== 'active' || !grantCovers(grant, order)) continue;
    if (!(await approverFault([order.serverId], grant.grantedBy ?? null))) return grant;
  }
  return null;
}
