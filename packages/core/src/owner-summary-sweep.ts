// The owner's one evening message (ISS-1855, REQ-130 BC-5): each project's day of owner asks, told
// once to its owner at 18:00 in UTC+7 (11:00 UTC), by the minute sweep of `master-health-sweep.ts`. The notice carries the project and the day as its
// key, so a second fire of the minute is held back; a project with no ask that day is told nothing.

import { emitNotification } from './notifications/index.js';
import { projectCreatorOf } from './projects/index.js';
import { ownerAskSummaryOf, projectsWithOwnerAsks } from './support/index.js';

export async function tellOwnerSummaries(now: Date = new Date()): Promise<number> {
  let told = 0;
  const day = now.toISOString().slice(0, 10);
  for (const projectId of await projectsWithOwnerAsks(now)) {
    const owner = await projectCreatorOf(projectId);
    const summary = await ownerAskSummaryOf(projectId, now);
    if (!owner || !summary) continue;
    await emitNotification({
      userId: owner,
      projectId,
      type: 'ops_alert',
      severity: summary.slipped > 0 ? 'warning' : 'info',
      title: summary.title,
      body: summary.body,
      dedupeKey: `owner-asks-summary:${projectId}:${day}`,
    });
    told += 1;
  }
  return told;
}

/** The minute the evening message is due: 18:00 in UTC+7, where the owner reads it. */
export const ownerSummaryDue = (now: Date) => now.getUTCHours() === 11 && now.getUTCMinutes() === 0;
