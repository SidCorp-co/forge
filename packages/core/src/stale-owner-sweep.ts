// One stale-issue digest a day per project, gated by the record of the last one, never by memory (ISS-2072).

import { createHash } from 'node:crypto';
import {
  issuesMovedSince,
  type MovedSince,
  STALE_OWNER_HOURS,
  type StaleIssue,
  staleIssuesOf,
} from './issues/index.js';
import { logger } from './lib/logger.js';
import { webBaseUrl } from './lib/web-base-url.js';
import { emitNotification, lastStaleDigest, staleDigestKey } from './notifications/index.js';
import { projectCreatorOf, projectHead } from './projects/index.js';
import { handOwnerNotice, STALE_DIGEST_WINDOW_MS } from './support/index.js';

const LINES_CHARS_OF_4000_FINDING = 3400;
const TITLE_CHARS = 60;

const clip = (text: string) =>
  text.length <= TITLE_CHARS ? text : `${text.slice(0, TITLE_CHARS - 1).trimEnd()}…`;

const lineOf = (s: StaleIssue) =>
  `${s.key} ${clip(s.title)}: ${s.hours} h since ${s.lastActivityAt.slice(0, 10)}${s.holder.kind === 'run' ? `, held by its run on ${s.holder.label}` : ''}`;

const crossedAt = (s: StaleIssue) =>
  new Date(s.lastActivityAt).getTime() + STALE_OWNER_HOURS * 3_600_000;

function movedLine(moved: MovedSince | null, since: Date | null): string | null {
  if (!moved || !since) return null;
  const said = (['closed', 'dropped', 'dispatched', 'parked'] as const)
    .filter((k) => moved[k] > 0)
    .map((k) => `${moved[k]} ${k}`);
  return said.length === 0
    ? null
    : `Since the last digest on ${since.toISOString().slice(0, 10)}: ${said.join(', ')}`;
}

function digestLines(items: readonly StaleIssue[], head: string | null, link: string): string[] {
  const lines = head ? [head] : [];
  let used = head ? head.length + 1 : 0;
  let shown = 0;
  for (const line of items.map(lineOf)) {
    if (shown > 0 && used + line.length + 1 > LINES_CHARS_OF_4000_FINDING) break;
    lines.push(line);
    used += line.length + 1;
    shown += 1;
  }
  if (shown < items.length) lines.push(`and ${items.length - shown} more: ${link}`);
  return lines;
}

const hand = (projectId: string, digest: string, lines: readonly string[]) =>
  handOwnerNotice({
    projectId,
    kind: 'stale-issues',
    key: `stale:${projectId}:${STALE_OWNER_HOURS}:${digest}`,
    lines,
    ask: "Each issue line is work nothing blocks and nobody owes an answer on, silent 24 hours or more. This is the day's one digest: post ONE message of at most 4000 characters that carries every line, never one per issue and never a sample: each issue by its title (the room screens an issue key out of a post) with how long it sat and since when, a 'Since the last digest' line where there is one, and the last line as it stands ('and K more' with its link, which opens the whole list). Say only what a line states; never give a reason the lines do not hold (no build slot, no queue, no capacity). Do not promise a time; the master is nudged separately.",
  }).catch((err) => {
    logger.error({ err, projectId }, 'stale-owner-sweep: the chat notice failed');
    return false;
  });

async function tellProject(
  projectId: string,
  items: readonly StaleIssue[],
  now: Date,
): Promise<number> {
  const last = await lastStaleDigest(projectId);
  if (last && now.getTime() - last.at.getTime() < STALE_DIGEST_WINDOW_MS) {
    // the day's digest stands; a chat that had no way to take it is handed the same one, once by its key
    await hand(projectId, last.digest, last.lines);
    return 0;
  }
  const moved = last ? await issuesMovedSince(projectId, last.at) : null;
  const isNew = (s: StaleIssue) => last === null || crossedAt(s) > last.at.getTime();
  const head = movedLine(moved, last?.at ?? null);
  if (last && !head && !items.some(isNew)) return 0;
  const [owner, project] = await Promise.all([projectCreatorOf(projectId), projectHead(projectId)]);
  if (!owner || !project) return 0;
  const digest = createHash('sha1')
    .update(
      [
        last?.at.toISOString() ?? 'first',
        ...items.map((s) => `${s.issueId}:${s.lastActivityAt}`),
      ].join('\n'),
    )
    .digest('hex')
    .slice(0, 12);
  const lines = digestLines(
    [...items.filter(isNew), ...items.filter((s) => !isNew(s))],
    head,
    `${webBaseUrl() ?? ''}/projects/${encodeURIComponent(project.slug)}/issues?f=stale`,
  );
  await emitNotification({
    userId: owner,
    projectId,
    issueId: null,
    type: 'ops_alert',
    severity: 'warning',
    title: `${items.length} issue${items.length === 1 ? ' has' : 's have'} sat ${STALE_OWNER_HOURS} h or more`,
    body: lines.join('\n'),
    dedupeKey: staleDigestKey(projectId, digest),
  });
  await hand(projectId, digest, lines);
  return items.length;
}

export async function tellStaleIssues(now: Date = new Date()): Promise<number> {
  const byProject = new Map<string, StaleIssue[]>();
  for (const stale of await staleIssuesOf(null, now, STALE_OWNER_HOURS)) {
    byProject.set(stale.projectId, [...(byProject.get(stale.projectId) ?? []), stale]);
  }
  let told = 0;
  for (const [projectId, items] of byProject) {
    try {
      told += await tellProject(projectId, items, now);
    } catch (err) {
      logger.error({ err, projectId }, 'stale-owner-sweep: a project failed');
    }
  }
  return told;
}
