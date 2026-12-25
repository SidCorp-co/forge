// A release job waiting on a box keeps the box's next freed slot (FB-1427).
//
// The box's runner hands each freed slot to the first project in core's served order that has work,
// so a release of a project served last starved behind other projects' stewards while its box sat at
// `max_job_panes`. Core cannot order the runner's sweep, but it can refuse what is prepared ahead of
// the release: a non-release prepare on a box where a release_batch job waits is refused by name.

import { MASTER_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { terminalAgentSessionStatuses } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { capabilityRefusalFor, releaseLabelAllows } from '../runners/index.js';
import { ADMITTED_RUNNER } from './pool-admission.js';
import { refuseDevice } from './refusals.js';

export interface WaitingRelease {
  jobId: string;
  projectId: string;
}

/**
 * The release_batch job a freed slot on `deviceId` is owed to: queued, unheld, past its retry
 * cooldown, of a project whose admitted runner on this box has a checkout and a live master here to
 * take it, and one this box's labels and capabilities admit. Oldest first.
 */
export async function releaseWaitingOnBox(deviceId: string): Promise<WaitingRelease | null> {
  const terminal = sql.join(
    terminalAgentSessionStatuses.map((s) => sql`${s}`),
    sql`, `,
  );
  const rows = (await db.execute(sql`
    SELECT j.id, j.project_id
    FROM jobs j
    JOIN runners r ON r.project_id = j.project_id AND r.device_id = ${deviceId}
    WHERE j.type = 'release_batch'
      AND j.status = 'queued'
      AND j.held_by IS NULL
      AND (j.retry_after_at IS NULL OR j.retry_after_at <= now())
      AND ${ADMITTED_RUNNER}
      AND COALESCE(btrim(r.repo_path), '') <> ''
      AND EXISTS (
        SELECT 1 FROM agent_sessions s
        WHERE s.project_id = j.project_id AND s.device_id = ${deviceId}
          AND s.kind = ${MASTER_SESSION_KIND} AND s.status NOT IN (${terminal})
      )
    ORDER BY j.queued_at ASC
    LIMIT 5
  `)) as unknown as Array<{ id: string; project_id: string }>;
  for (const row of rows) {
    const args = { jobId: row.id, deviceId };
    if (!(await releaseLabelAllows(args))) continue;
    if (await capabilityRefusalFor(args)) continue;
    return { jobId: row.id, projectId: row.project_id };
  }
  return null;
}

/**
 * Refuses `RELEASE_WAITS_ON_THIS_BOX`, naming the waiting job, when `job` is not a release and one
 * waits on this box. `findWaiting` is the read above, injected so the rule is testable alone.
 */
export async function refuseWhileReleaseWaits(
  job: { id: string; type: string; projectId: string | null },
  deviceId: string,
  findWaiting: (deviceId: string) => Promise<WaitingRelease | null> = releaseWaitingOnBox,
): Promise<void> {
  if (job.type === 'release_batch') return;
  const waiting = await findWaiting(deviceId);
  if (!waiting) return;
  logger.info(
    { jobId: job.id, deviceId, waitingJobId: waiting.jobId, waitingProjectId: waiting.projectId },
    'pool prepare refused: a release waits on this box for its next free slot',
  );
  throw refuseDevice(
    'RELEASE_WAITS_ON_THIS_BOX',
    `job ${job.id} was not taken: release job ${waiting.jobId} (project ${waiting.projectId}) waits on this box ` +
      "for a free job slot (the box's max_job_panes is its ceiling), so the next freed slot is the release's. " +
      'Take it again once that release job is running.',
  );
}
