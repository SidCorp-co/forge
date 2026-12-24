// The owner's one evening message (REQ-130 BC-5): each project's day, told once at 18:00 in UTC+7, a quiet day as one line.

import { logger } from './lib/logger.js';
import { emitNotification } from './notifications/index.js';
import { projectCreatorOf } from './projects/index.js';
import { agentRunShareLine, agentRunShareOf, projectsWithAgentRuns } from './schedules/index.js';
import {
  handOwnerNotice,
  ownerAskSummaryOf,
  projectsWithIssueMoves,
  projectsWithOwnerAsks,
} from './support/index.js';

export async function tellOwnerSummaries(now: Date = new Date()): Promise<number> {
  let told = 0;
  const day = now.toISOString().slice(0, 10);
  const projectIds = new Set([
    ...(await projectsWithOwnerAsks(now)),
    ...(await projectsWithAgentRuns(now)),
    ...(await projectsWithIssueMoves(now)),
  ]);
  for (const projectId of projectIds) {
    const owner = await projectCreatorOf(projectId);
    const asks = await ownerAskSummaryOf(projectId, now);
    const runs = agentRunShareLine(await agentRunShareOf(projectId, now));
    if (!owner) continue;
    const summary = {
      title:
        asks?.title ?? (runs ? 'Today: scheduled agent runs' : 'Today: no asks, nothing slipped'),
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
    await handOwnerNotice({
      projectId,
      kind: 'owner-evening',
      lines: summary.body ? summary.body.split('\n') : [summary.title],
      ask: "This is the owner's one evening message: the day's asks, each with its record, status and who it waits on; where nothing slipped it is one line. Say it in his language and your own words, one post; if the room refuses the post, reword it and post again, never filler.",
    }).catch((err) => logger.error({ err, projectId }, 'owner-summary: the chat notice failed'));
    told += 1;
  }
  return told;
}

export const ownerSummaryDue = (now: Date) => now.getUTCHours() === 11 && now.getUTCMinutes() === 0;
