import type { jobs } from '../db/schema.js';
import { publishPipelineHealthChanged } from '../issues/index.js';
import { syncAgentSessionLifecycle } from './agent-session-link.js';
import { pushJobChanged } from './job-push.js';

type JobRow = typeof jobs.$inferSelect;

/** What a job ending `cancelled` owes everyone else: its session, its watchers, its issue's health. */
export async function announceCancelled(row: JobRow): Promise<void> {
  await syncAgentSessionLifecycle(row, 'cancelled');
  await pushJobChanged(row, 'job.cancelled', {
    jobId: row.id,
    projectId: row.projectId,
    status: 'cancelled',
  });
  if (row.issueId) await publishPipelineHealthChanged(row.projectId, [row.issueId]);
}
