// The owner's line for work that sat a day (REQ-130 BC-2): an unblocked issue silent for 24 hours is
// told to its project's owner, one line per issue, with the hours and who holds it. The 12-hour half
// is the master's owed line (`masters/owed-stale.ts`); this half is for the person, so it asks
// nothing of an agent and moves no issue. A notice carries the stretch's key, so a repeat of the
// same silence is held back, and any move or comment on the issue starts a new stretch.

import { STALE_OWNER_HOURS, staleIssuesOf } from './issues/index.js';
import { logger } from './lib/logger.js';
import { emitNotification } from './notifications/index.js';
import { projectCreatorOf } from './projects/index.js';
import { handOwnerNotice } from './support/index.js';

export async function tellStaleIssues(now: Date = new Date()): Promise<number> {
  let told = 0;
  const owners = new Map<string, string | null>();
  for (const stale of await staleIssuesOf(null, now, STALE_OWNER_HOURS)) {
    if (!owners.has(stale.projectId))
      owners.set(stale.projectId, await projectCreatorOf(stale.projectId));
    const owner = owners.get(stale.projectId);
    if (!owner) continue;
    const holder =
      stale.holder.kind === 'run' ? `its run on ${stale.holder.label}` : 'the project master';
    await emitNotification({
      userId: owner,
      projectId: stale.projectId,
      issueId: stale.issueId,
      type: 'ops_alert',
      severity: 'warning',
      title: `${stale.key} has sat ${stale.hours} h`,
      body: `${stale.title}. Nothing blocks it and nobody owes an answer; ${holder} holds it, at ${stale.status}.`,
      dedupeKey: `stale-issue:${stale.issueId}:${stale.lastActivityAt}`,
    });
    told += 1;
    try {
      await handOwnerNotice({
        projectId: stale.projectId,
        kind: 'stale-issues',
        key: `stale:${stale.issueId}:${STALE_OWNER_HOURS}:${stale.lastActivityAt}`,
        lines: [
          `${stale.key} ${stale.title}: silent ${stale.hours} h at ${stale.status}, held by ${holder}`,
        ],
        ask: 'The line is an issue nothing blocks and nobody owes an answer on, silent 24 hours or more. Tell the owner in one line, in his language and your own words: the issue by its title (the room screens an issue key out of a post), how long it sat, who holds it. Do not promise a time; the master is nudged separately.',
      });
    } catch (err) {
      logger.error({ err, issue: stale.issueId }, 'stale-owner-sweep: the chat notice failed');
    }
  }
  return told;
}
