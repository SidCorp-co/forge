// The owner's one evening message (ISS-1855, REQ-130 BC-5): each project's day of owner asks, told
// once to its owner at 18:00 in UTC+7 (11:00 UTC), by the minute sweep of `master-health-sweep.ts`. The notice carries the project and the day as its
// key, so a second fire of the minute is held back; a project with no ask and no scheduled agent run that day is told nothing.

import { logger } from './lib/logger.js';
import { emitNotification } from './notifications/index.js';
import { projectCreatorOf } from './projects/index.js';
import { agentRunShareLine, agentRunShareOf, projectsWithAgentRuns } from './schedules/index.js';
import { handOwnerNotice, ownerAskSummaryOf, projectsWithOwnerAsks } from './support/index.js';

export async function tellOwnerSummaries(now: Date = new Date()): Promise<number> {
  let told = 0;
  const day = now.toISOString().slice(0, 10);
  // a project with scheduled agent runs is told how many of them acted, beside its asks (ISS-2047, REQ-139)
  const projectIds = new Set([
    ...(await projectsWithOwnerAsks(now)),
    ...(await projectsWithAgentRuns(now)),
  ]);
  for (const projectId of projectIds) {
    const owner = await projectCreatorOf(projectId);
    const asks = await ownerAskSummaryOf(projectId, now);
    const runs = agentRunShareLine(await agentRunShareOf(projectId, now));
    if (!owner || (!asks && !runs)) continue;
    const summary = {
      title: asks?.title ?? 'Today: scheduled agent runs',
      slipped: asks?.slipped ?? 0,
      body: [asks?.body, runs].filter(Boolean).join('\n') || null,
    };
    await emitNotification({
      userId: owner,
      projectId,
      type: 'ops_alert',
      severity: summary.slipped > 0 ? 'warning' : 'info',
      title: summary.title,
      body: summary.body,
      dedupeKey: `owner-asks-summary:${projectId}:${day}`,
    });
    // the bell above is the backstop; the chat he reads is handed the same facts, once (BC-5)
    await handOwnerNotice({
      projectId,
      kind: 'owner-evening',
      lines: summary.body ? summary.body.split('\n') : [summary.title],
      ask: "This is the owner's one evening message: the day's asks, each with its record, status and who it waits on; where nothing slipped it is one line. Say it in his language and your own words, one post.",
    }).catch((err) => logger.error({ err, projectId }, 'owner-summary: the chat notice failed'));
    told += 1;
  }
  return told;
}

/** The minute the evening message is due: 18:00 in UTC+7, where the owner reads it. */
export const ownerSummaryDue = (now: Date) => now.getUTCHours() === 11 && now.getUTCMinutes() === 0;
