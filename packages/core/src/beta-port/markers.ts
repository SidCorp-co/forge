
import type { IssueStatus } from '@forge/contracts/issue-machine';
import {
  type LandingArtifact,
  type ReadPaths,
  SHIPS_NOTHING,
} from '@forge/contracts/landing-artifacts';
import type {
  PeerLanding,
  PeerMergeMark,
  PeerReleaseNote,
} from '../integrations/peer-forge/index.js';
import { textNamesIssueKey } from '../lib/issue-ref.js';

/** 0 not started, 1 in flight or parked, 2 landed, 3 awaiting release, 4 closed; an unnamed status is 0 so it never holds a move. */
export const BETA_PORT_PROGRESS: Readonly<Record<string, number>> = {
  in_progress: 1,
  needs_info: 1,
  on_hold: 1,
  dropped: 1,
  developed: 2,
  testing: 2,
  tested: 2,
  releasing: 3,
  awaiting_release: 3,
  closed: 4,
};

export function progressOf(status: string): number {
  return BETA_PORT_PROGRESS[status] ?? 0;
}

export function hasLanded(status: string): boolean {
  return progressOf(status) >= progressOf('developed');
}

export function movesBackward(betaStatus: string, target: string): boolean {
  return progressOf(target) < progressOf(betaStatus);
}

export const UNPORTED_BETA_STATUSES: ReadonlySet<string> = new Set<string>(['dropped']);

export function leftOnBeta(beta: { status: string; marked: boolean | null }): string | null {
  if (beta.marked === true) return `${beta.status}, merge-marked`;
  if (beta.status === 'in_progress' || hasLanded(beta.status)) return beta.status;
  return null;
}

export function portedFirstLine(betaKey: string, betaIssueId: string): string {
  return `Ported from forge-beta ${betaKey} (${betaIssueId}).`;
}

export function portedDescription(
  betaKey: string,
  betaIssueId: string,
  body: string | null | undefined,
): string {
  const text = body?.trim();
  return [portedFirstLine(betaKey, betaIssueId), ...(text ? ['', text] : [])].join('\n');
}

export function betaIssueLink(webUrl: string, betaSlug: string, betaIssueId: string): string {
  return `${webUrl.replace(/\/+$/, '')}/projects/${encodeURIComponent(betaSlug)}/issues/${betaIssueId}`;
}

export function portedFeedbackBody(
  beta: { key: string; id: string },
  link: string | null,
  body: string | null | undefined,
): string {
  const text = body?.trim();
  return [
    portedFirstLine(beta.key, beta.id),
    ...(link ? [`Beta: ${link}`] : []),
    ...(text ? ['', text] : []),
  ].join('\n');
}

export function portedFeedbackDedupKey(betaIssueId: string): string {
  return `forge-beta:${betaIssueId}`;
}

export function feedbackSeqOf(key: string): number | null {
  const seq = /^FB-(\d{1,9})$/i.exec(key)?.[1];
  return seq ? Number(seq) : null;
}

export function feedbackMirroredComment(
  devKeys: readonly string[],
  feedbackKey: string,
  devStatus: string,
): string {
  return `forge-dev ${devKeys.join(', ')} (from ${feedbackKey}) reached ${devStatus}; this issue follows it.`;
}

export type FeedbackTold = 'requirement' | 'answer' | 'declined' | 'duplicate';

export function feedbackToldComment(
  feedbackKey: string,
  told: FeedbackTold,
  answer: string | null,
): string {
  const said = answer?.trim();
  switch (told) {
    case 'requirement':
      return `forge-dev ${feedbackKey} was routed to a requirement; its work is planned there. This issue's status is not moved.`;
    case 'answer':
      return `forge-dev ${feedbackKey} was answered${said ? `: ${said}` : '.'} This issue's status is not moved.`;
    case 'declined':
      return `forge-dev ${feedbackKey} was declined. This issue's status is not moved.`;
    case 'duplicate':
      return `forge-dev ${feedbackKey} duplicates another item; its work is followed there. This issue's status is not moved.`;
  }
}

export function isPortStub(
  description: string | null,
  betaKey: string,
  betaIssueId: string,
): boolean {
  return (description ?? '').trimEnd() === portedFirstLine(betaKey, betaIssueId);
}

export function portedComment(devKey: string): string {
  return `Ported to forge-dev: ${devKey}`;
}

// a marker is a comment's own first non-empty line, never the phrase quoted in prose
const MARKER_LINE = /^ported to forge-dev(?![A-Za-z0-9-])/i;
const MARKER_KEY = /^ported to forge-dev:?\s*([A-Za-z][A-Za-z0-9]*-\d+)(?![A-Za-z0-9-])/i;

function markerLineOf(body: string): string {
  return (
    body
      .split(/\r?\n/)
      .find((line) => line.trim() !== '')
      ?.trim() ?? ''
  );
}

export function isPortedMarker(body: string): boolean {
  return MARKER_LINE.test(markerLineOf(body));
}

export function markerDevKey(body: string): string | null {
  return MARKER_KEY.exec(markerLineOf(body))?.[1]?.toUpperCase() ?? null;
}

export const MARKER_LINE_TO_WRITE = '`Ported to forge-dev: <ISS-n|FB-n>`';

export function firstLineOf(description: string | null): string {
  return (description ?? '').split(/\r?\n/, 1)[0] ?? '';
}

export function firstLineNamesBetaIssue(
  firstLine: string,
  beta: { id: string; key: string },
): boolean {
  const line = firstLine.toLowerCase();
  if (line.includes(beta.id.toLowerCase())) return true;
  if (!line.includes('forge-beta')) return false;
  return textNamesIssueKey(firstLine, beta.key);
}

/** `draft` is not mirrored: a dev issue held at draft says nothing about the work beta should record. */
export const DEV_TO_BETA_STATUS: Readonly<Record<IssueStatus, string | null>> = {
  draft: null,
  open: 'open',
  reopen: 'reopen',
  in_progress: 'in_progress',
  approved: 'approved',
  needs_info: 'needs_info',
  on_hold: 'on_hold',
  awaiting_release: 'awaiting_release',
  closed: 'closed',
  dropped: 'dropped',
};

export function mirrorTarget(devStatus: string): string | null {
  return (DEV_TO_BETA_STATUS as Record<string, string | null>)[devStatus] ?? null;
}

export function mirrorReason(devKey: string, devStatus: string, shippedIn?: string | null): string {
  const release = shippedIn ? `, shipped in forge-dev release ${shippedIn}` : '';
  return `Mirrored from forge-dev ${devKey}, which moved to ${devStatus}${release}.`;
}

export function passedOverWhy(
  pair: {
    lastTriedStatus: string | null;
    lastMirroredStatus: string | null;
    betaReached: string | null;
  },
  devStatus: string,
  betaStatus: string,
): string | null {
  const target = mirrorTarget(devStatus);
  if (target === null || progressOf(target) <= progressOf(betaStatus)) return null;
  const last = pair.lastTriedStatus ?? pair.lastMirroredStatus;
  const left = pair.betaReached ?? last;
  return `the last try (${last ?? 'none'}) left beta at ${left ?? 'an unrecorded status'} and it was moved to ${betaStatus} on beta since, so it is not moved again`;
}

export function mirrorRefusedComment(devKey: string, devStatus: string, code: string): string {
  return `forge-dev ${devKey} moved to ${devStatus}; forge-beta refused the matching move: ${code}.`;
}

export function devLanding(dev: {
  key: string;
  mergedLanding: string | null;
  mergedCommitSha: string | null;
}): string {
  const where = dev.mergedLanding
    ? ` at ${dev.mergedLanding}`
    : dev.mergedCommitSha
      ? ` at commit ${dev.mergedCommitSha.slice(0, 12)}`
      : '';
  return `forge-dev ${dev.key}${where}`;
}

export function landedNote(devKey: string): string {
  return `Worked and shipped on forge-dev as ${devKey}; beta records its status (owner ruling beta-issues-are-worked-on-dev).`;
}

/** In git beta refuses a `landing` (LANDING_NOT_THIS_SHAPE): send the merged commit, never a guessed one. */
export function landingMark(
  dev: {
    key: string;
    mergedLanding: string | null;
    mergedCommitSha: string | null;
    mergedAt: Date | null;
  },
  landing: PeerLanding,
  release: ReleaseNamed | null = null,
): { ok: true; mark: PeerMergeMark; says: string } | { ok: false; refusal: string } {
  const note = landedNote(dev.key);
  if (landing.shape === 'outside_git') {
    return {
      ok: true,
      mark: { landing: devLanding(dev), note },
      says: `its landing recorded as ${devLanding(dev)}`,
    };
  }
  if (!dev.mergedCommitSha) {
    if (release?.commit) {
      const fromRelease = `the commit of forge-dev release ${release.version}, which shipped it, as the dev issue's own mark holds none`;
      return {
        ok: true,
        mark: {
          commit: release.commit,
          target: landing.target,
          mergedAt: dev.mergedAt?.toISOString() ?? null,
          note: `${note} Its merge mark holds no commit; this one is ${fromRelease}.`,
        },
        says: `its landing recorded as commit ${release.commit.slice(0, 12)} on ${landing.target}, from the release record of forge-dev ${release.version}`,
      };
    }
    return {
      ok: false,
      refusal: `BETA_PORT_NO_MERGED_COMMIT: ${dev.key} holds no merged commit and no forge-dev release that shipped it names one, and the beta project lands in git, so a mark names a commit and none was sent`,
    };
  }
  return {
    ok: true,
    mark: {
      commit: dev.mergedCommitSha,
      target: landing.target,
      mergedAt: dev.mergedAt?.toISOString() ?? null,
      note,
    },
    says: `its landing recorded as commit ${dev.mergedCommitSha.slice(0, 12)} on ${landing.target}`,
  };
}

export function nearestReason(devKey: string, refused: string): string {
  return `Mirrored from forge-dev ${devKey}, which moved to closed; forge-beta refused closed (${refused}), and this is the nearest status toward it that it takes.`;
}

/** A pair tried before `lastTriedStatus` existed recorded 'mirrored' whether beta took it or not, so it is tried once more. */
export function owesTry(
  pair: {
    lastMirroredStatus: string | null;
    lastTriedStatus: string | null;
    betaReached: string | null;
  },
  devStatus: string,
  betaStatus: string,
): 'try' | 'retry-old' | 'retry-close' | null {
  if (pair.lastTriedStatus !== null) {
    if (devStatus !== pair.lastTriedStatus) return 'try';
    const closeOwed =
      devStatus === 'closed' && betaStatus !== 'closed' && betaStatus === pair.betaReached;
    return closeOwed ? 'retry-close' : null;
  }
  if (devStatus !== pair.lastMirroredStatus) return 'try';
  const target = mirrorTarget(devStatus);
  return target !== null && target !== betaStatus ? 'retry-old' : null;
}

export interface ReleaseNamed {
  version: string;
  commit: string | null;
}

export function releaseRecordAccount(
  twinSlug: string,
  devKey: string,
  release: ReleaseNamed,
): string {
  const at = release.commit ? ` at commit ${release.commit}` : '';
  return `forge-dev released ${twinSlug} ${release.version}${at}, carrying ${devKey}. The work was done and shipped on forge-dev; the beta port records that release here (owner ruling beta-issues-are-worked-on-dev).`;
}

export function releaseRecordRef(twinSlug: string, release: ReleaseNamed): string {
  return `forge-dev ${twinSlug} ${release.version}`;
}

export function closeRefusedComment(
  devKey: string,
  release: ReleaseNamed | null,
  codes: string,
): string {
  const how = release ? ` by its release ${release.version}` : '';
  return `forge-dev ${devKey} was closed${how}; forge-beta refused to close this issue to match: ${codes}. The beta port keeps trying at every fire until it closes.`;
}

export function betaReleaseNote(dev: {
  releaseNotes: {
    section: string;
    userFacing: string;
    technical?: string | null | undefined;
  } | null;
}): PeerReleaseNote | null {
  const note = dev.releaseNotes;
  if (!note) return null;
  return { section: note.section, userFacing: note.userFacing, technical: note.technical ?? null };
}

/** Record categories build nothing a beta issue asked for; every other named category delivers. */
export const RECORD_CATEGORIES: ReadonlySet<string> = new Set([
  'docs',
  'documentation',
  'research',
  'spike',
  'review',
]);

export type DeliveryClass = 'delivery' | 'record' | 'unclassified';

export function deliveryClassOf(dev: {
  category: string | null;
  mergedPaths: ReadPaths | null;
  mergedArtifacts: LandingArtifact[] | null;
}): DeliveryClass {
  const category = dev.category?.trim().toLowerCase() ?? '';
  if (category !== '') return RECORD_CATEGORIES.has(category) ? 'record' : 'delivery';
  if ((dev.mergedPaths?.changes.length ?? 0) > 0) return 'delivery';
  if ((dev.mergedArtifacts ?? []).some((a) => !SHIPS_NOTHING.includes(a.surface)))
    return 'delivery';
  return 'unclassified';
}

export function correctionTarget(betaStatus: string, deliveryTarget: string | null): string {
  if (betaStatus === 'closed' || deliveryTarget === null) return 'reopen';
  return deliveryTarget;
}

export function correctionComment(
  feedbackKey: string,
  recordKeys: readonly string[],
  wasAt: string,
  to: string,
  deliveryKeys: readonly string[],
): string {
  const delivery =
    deliveryKeys.length > 0
      ? `its delivery, ${deliveryKeys.join(', ')}, has not shipped`
      : `no forge-dev issue that delivers it is routed yet`;
  return `Correction: this issue was moved to ${wasAt} on forge-dev ${recordKeys.join(', ')} (from ${feedbackKey}), which only records or documents the work and delivers nothing; ${delivery}. It is moved back to ${to}.`;
}

export function heldUnclassifiedWhy(feedbackKey: string, devKeys: readonly string[]): string {
  return `BETA_PORT_DELIVERY_UNCLASSIFIED: ${devKeys.join(', ')} (from ${feedbackKey}) hold no category and no landing that says whether they deliver this issue or only record it`;
}

export function heldUnclassifiedComment(why: string): string {
  return `${why}. This issue's status is not moved until each is given a category (docs for a record, anything else for the work); the beta port reads it again at every fire.`;
}
