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
const TITLE_CHARS = 36;

const clip = (text: string) =>
  text.length <= TITLE_CHARS ? text : `${text.slice(0, TITLE_CHARS - 1).trimEnd()}…`;

const MASTER_ACT =
  'owner: the project master; act: move it now, dispatch it or park it at on_hold with the reason and the date that ends the hold';

const needsPostLine = (s: StaleIssue) => s.status !== 'needs_info';

const lineOf = (s: StaleIssue, base: string, slug: string) =>
  `${clip(s.title)} (${base}/projects/${encodeURIComponent(slug)}/issues/${s.issueId}): ${s.hours} h${
    s.holder.kind === 'run'
      ? `; owner: its run on ${s.holder.label}; act: confirm the run is alive, or free the lease`
      : ''
  }`;

/**
 * The one line a queue owner is told when the digest's only act is theirs (ISS-2139 c8): the count and the
 * oldest item with its age, never a list. Not sent from here: `handOwnerNotice` reaches the project's own
 * thread or the project owner's DM and has no route to another person's channel.
 */
export function queueOwnerLine(items: readonly StaleIssue[]): string | null {
  const oldest = [...items].sort((a, b) => b.hours - a.hours)[0];
  return oldest ? `${items.length} việc chưa ai nhận; cũ nhất — ${clip(oldest.title)}: ${oldest.hours} giờ` : null; // i18n-allow: the owner's language
}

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

function digestLines(
  items: readonly StaleIssue[],
  head: string | null,
  link: string,
  base: string,
  slug: string,
): string[] {
  const lines = head ? [head] : [];
  let used = head ? head.length + 1 : 0;
  let shown = 0;
  const left: StaleIssue[] = [];
  for (const item of items) {
    const line = lineOf(item, base, slug);
    if (shown > 0 && used + line.length + 1 > LINES_CHARS_OF_4000_FINDING) {
      left.push(item);
      continue;
    }
    lines.push(line);
    used += line.length + 1;
    shown += 1;
  }
  if (left.length > 0) {
    const oldest = [...left].sort((a, b) => b.hours - a.hours)[0] as StaleIssue;
    lines.push(
      `and ${left.length} more, oldest ${clip(oldest.title)}: ${oldest.hours} h; the lines without an owner are the project master's: ${link}`,
    );
  }
  return lines;
}

export const staleAsk = (masterActs: readonly string[]) =>
  `A line that names no owner is the project master's, and its act is the same for all: ${MASTER_ACT}. Each issue line is work nothing blocks, silent 24 hours or more, with who owes the move and the act. This is the day's one digest. Write it in the language of the thread it is posted in: read that thread's earlier messages and answer in their language, never assume English. Post ONE message of at most 4000 characters that carries every line (never a sample), each as the issue's title linked to its record with its link, how long it sat, who owes the move and what they do; do not write an issue key (the room screens one out of a post). Put a 'Since the last digest' line first only where there is one, and an 'and K more' line with its link only where the last line says so. Say only what a line states; never give a reason the lines do not hold (no build slot, no queue, no capacity), and name no time for when anything will be done.${
    masterActs.length === 0
      ? ''
      : ` Not lines for the thread, the project master's own acts to take now (a read, a credential or a landing the project already holds): ${masterActs.join('; ')}.`
  }`;

const hand = (
  projectId: string,
  digest: string,
  lines: readonly string[],
  masterActs: readonly string[] = [],
) =>
  handOwnerNotice({
    projectId,
    kind: 'stale-issues',
    key: `stale:${projectId}:${STALE_OWNER_HOURS}:${digest}`,
    lines,
    ask: staleAsk(masterActs),
  }).catch((err) => {
    logger.error({ err, projectId }, 'stale-owner-sweep: the chat notice failed');
    return false;
  });

async function tellProject(
  projectId: string,
  all: readonly StaleIssue[],
  now: Date,
): Promise<number> {
  const items = all.filter(needsPostLine);
  const owedByMaster = all.filter((s) => !needsPostLine(s));
  const last = await lastStaleDigest(projectId);
  if (last && now.getTime() - last.at.getTime() < STALE_DIGEST_WINDOW_MS) {
    await hand(projectId, last.digest, last.lines);
    return 0;
  }
  const moved = last ? await issuesMovedSince(projectId, last.at) : null;
  const isNew = (s: StaleIssue) => last === null || crossedAt(s) > last.at.getTime();
  const head = movedLine(moved, last?.at ?? null);
  if (items.length === 0) return 0;
  if (last && !head && !items.some(isNew)) return 0;
  const [owner, project] = await Promise.all([projectCreatorOf(projectId), projectHead(projectId)]);
  if (!owner || !project) return 0;
  const base = webBaseUrl() ?? '';
  const masterActs = owedByMaster.map(
    (s) =>
      `${clip(s.title)} (${base}/projects/${encodeURIComponent(project.slug)}/issues/${s.issueId})`,
  );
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
    `${base}/projects/${encodeURIComponent(project.slug)}/issues?f=stale`,
    base,
    project.slug,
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
  await hand(projectId, digest, lines, masterActs);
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
