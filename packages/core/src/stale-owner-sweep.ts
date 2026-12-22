// The owner's line for work that sat a day (REQ-130 BC-2): unblocked issues silent for 24 hours are
// told to their project's owner as ONE digest per project per pass (ISS-2072), each item with its key
// and last-activity date, never one post per item. The 12-hour half is the master's owed line
// (`masters/owed-stale.ts`); this half is for the person, so it asks nothing of an agent and moves no
// issue. A digest carries the set of stretches it lists, so a repeat of the same silences is held
// back, and any move or comment on an issue starts a new stretch. The facts name only what the record
// holds: that nothing blocks the issue and who holds its lease, never a cause such as a build slot.

import { createHash } from 'node:crypto';
import { STALE_OWNER_HOURS, type StaleIssue, staleIssuesOf } from './issues/index.js';
import { logger } from './lib/logger.js';
import { emitNotification } from './notifications/index.js';
import { projectCreatorOf } from './projects/index.js';
import { handOwnerNotice } from './support/index.js';

const holderOf = (stale: StaleIssue) =>
  stale.holder.kind === 'run' ? `leased to its run on ${stale.holder.label}` : 'no run holds it';

export async function tellStaleIssues(now: Date = new Date()): Promise<number> {
  const byProject = new Map<string, StaleIssue[]>();
  for (const stale of await staleIssuesOf(null, now, STALE_OWNER_HOURS)) {
    byProject.set(stale.projectId, [...(byProject.get(stale.projectId) ?? []), stale]);
  }
  let told = 0;
  for (const [projectId, items] of byProject) {
    const owner = await projectCreatorOf(projectId);
    if (!owner) continue;
    const stretches = items.map((s) => `${s.issueId}:${s.lastActivityAt}`).sort();
    const digest = createHash('sha1').update(stretches.join('\n')).digest('hex').slice(0, 12);
    const lines = items.map(
      (s) =>
        `${s.key} ${s.title}: silent ${s.hours} h since ${s.lastActivityAt.slice(0, 10)} at ${s.status}; nothing blocks it and nobody owes an answer; ${holderOf(s)}`,
    );
    await emitNotification({
      userId: owner,
      projectId,
      issueId: null,
      type: 'ops_alert',
      severity: 'warning',
      title: `${items.length} issue${items.length === 1 ? ' has' : 's have'} sat ${STALE_OWNER_HOURS} h or more`,
      body: lines.join('\n'),
      dedupeKey: `stale-issue:${projectId}:${digest}`,
    });
    told += items.length;
    try {
      await handOwnerNotice({
        projectId,
        kind: 'stale-issues',
        key: `stale:${projectId}:${STALE_OWNER_HOURS}:${digest}`,
        lines,
        ask: 'Each line is an issue nothing blocks and nobody owes an answer on, silent 24 hours or more. Post ONE message for all lines, never one per issue: the issues by title (the room screens an issue key out of a post), how long each sat, who holds it. Say only what a line states; never give a reason the lines do not hold (no build slot, no queue, no capacity). Do not promise a time; the master is nudged separately.',
      });
    } catch (err) {
      logger.error({ err, projectId }, 'stale-owner-sweep: the chat notice failed');
    }
  }
  return told;
}
