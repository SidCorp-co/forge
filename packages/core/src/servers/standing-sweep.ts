// The clock under standing certificates (ISS-1847, REQ-126 BC-8, BC-18, BC-24): the sweep that renews
// them. Without it a chain renewed only when somebody listed the project's grants, so a standing
// certificate lapsed whenever its holder and the agent were both quiet.

import { and, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { serverAccessGrants } from '../db/schema-servers.js';
import { logger } from '../lib/logger.js';
import type { Timer } from '../schedules/index.js';
import { reapStaleAccess } from './access.js';
import { renewStanding } from './access-standing.js';

/**
 * The timed half of renewal: a standing certificate renews on its own clock, never only when the
 * agent or its grantee happens to list grants. Each project with a standing chain still inside its
 * days is renewed in turn; one that throws is logged by name and never starves the others.
 */
export async function renewAllStanding(
  now: Date = new Date(),
): Promise<{ projects: number; renewed: number; failed: number }> {
  const due = await db
    .selectDistinct({ projectId: serverAccessGrants.projectId })
    .from(serverAccessGrants)
    .where(
      and(
        eq(serverAccessGrants.kind, 'ssh_cert'),
        isNotNull(serverAccessGrants.standingId),
        isNull(serverAccessGrants.revokedAt),
        gt(serverAccessGrants.standingUntil, now),
      ),
    );
  let renewed = 0;
  let failed = 0;
  for (const { projectId } of due) {
    try {
      await reapStaleAccess(projectId, now);
      renewed += await renewStanding(projectId, now);
    } catch (err) {
      failed += 1;
      logger.error({ err, projectId }, 'servers.standing-renew: a project failed to renew');
    }
  }
  return { projects: due.length, renewed, failed };
}

/** The minute clock of renewal (REQ-126 BC-8, BC-18): registered in `timer-registry.ts`. */
export const standingRenewTimer: Timer = {
  kind: 'cluster',
  name: 'servers.standing-renew',
  cron: '* * * * *',
  run: async () => {
    const out = await renewAllStanding();
    if (out.renewed > 0 || out.failed > 0) logger.info(out, 'servers.standing-renew: renewed');
  },
};
