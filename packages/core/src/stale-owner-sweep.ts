// One digest per project, again only for a newly stale item or a changed set an hour on (ISS-2072).

import { createHash } from 'node:crypto';
import { STALE_OWNER_HOURS, type StaleIssue, staleIssuesOf } from './issues/index.js';
import { logger } from './lib/logger.js';
import { webBaseUrl } from './lib/web-base-url.js';
import { emitNotification, lastStaleDigestAt } from './notifications/index.js';
import { projectCreatorOf } from './projects/index.js';
import { handOwnerNotice } from './support/index.js';

const holderOf = (stale: StaleIssue) =>
  stale.holder.kind === 'run' ? `leased to its run on ${stale.holder.label}` : 'no run holds it';

// the finding the agent posts is capped (`supportCheckResultRequestSchema`, 4000 characters): the lines
// handed to it fill 3000 of them, so one post can carry every line it is handed and the pointer to the rest
const LINE_CHARS = 3000;
// `ids` is null where the memory is the record's (after a restart): who is new is read from when each item crossed 24 h
const toldAt = new Map<string, { at: number; ids: Set<string> | null }>();

function fitted(all: readonly string[], fullList: string): string[] {
  let used = 0;
  let n = 0;
  while (n < all.length && used + (all[n]?.length ?? 0) + 1 <= LINE_CHARS)
    used += (all[n++]?.length ?? 0) + 1;
  n = Math.max(n, 1);
  return n >= all.length
    ? [...all]
    : [...all.slice(0, n), `and ${all.length - n} more: the full list is ${fullList}`];
}

export async function tellStaleIssues(now: Date = new Date()): Promise<number> {
  const byProject = new Map<string, StaleIssue[]>();
  for (const stale of await staleIssuesOf(null, now, STALE_OWNER_HOURS)) {
    byProject.set(stale.projectId, [...(byProject.get(stale.projectId) ?? []), stale]);
  }
  let told = 0;
  for (const [projectId, items] of byProject) {
    const owner = await projectCreatorOf(projectId);
    if (!owner) continue;
    const last = toldAt.has(projectId) ? null : await lastStaleDigestAt(projectId);
    const before: { at: number; ids: Set<string> | null } | undefined =
      toldAt.get(projectId) ?? (last ? { at: last.getTime(), ids: null } : undefined);
    const crossedSince = (s: StaleIssue, at: number) =>
      new Date(s.lastActivityAt).getTime() + STALE_OWNER_HOURS * 3_600_000 > at;
    const fresh =
      !before ||
      items.some((s) => (before.ids ? !before.ids.has(s.issueId) : crossedSince(s, before.at)));
    // a restart keeps the hour but not the set it was told: any digest after one is a change then
    const changed = !before?.ids || items.length !== before.ids.size;
    if (!fresh && !(changed && now.getTime() - before.at >= 3_600_000)) continue;
    toldAt.set(projectId, { at: now.getTime(), ids: new Set(items.map((s) => s.issueId)) });
    const stretches = items.map((s) => `${s.issueId}:${s.lastActivityAt}`).sort();
    const digest = createHash('sha1').update(stretches.join('\n')).digest('hex').slice(0, 12);
    const all = items.map(
      (s) =>
        `${s.key} ${s.title}: silent ${s.hours} h since ${s.lastActivityAt.slice(0, 10)} at ${s.status}; nothing blocks it and nobody owes an answer; ${holderOf(s)}`,
    );
    const lines = fitted(all, `${webBaseUrl() ?? ''}/api/projects/${projectId}/issues/stale`);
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
        ask: "Each line is an issue nothing blocks and nobody owes an answer on, silent 24 hours or more. Post ONE message of at most 4000 characters that carries every line, never one per issue and never a sample: each issue by its title (the room screens an issue key out of a post) with how long it sat and since when, and the last line as it stands ('and K more' with the link to the full list). Say only what a line states; never give a reason the lines do not hold (no build slot, no queue, no capacity). Do not promise a time; the master is nudged separately.",
      });
    } catch (err) {
      logger.error({ err, projectId }, 'stale-owner-sweep: the chat notice failed');
    }
  }
  return told;
}
