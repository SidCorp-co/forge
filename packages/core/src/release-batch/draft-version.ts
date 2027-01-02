// The version the draft release takes: the version rule asked about the roster waiting at the gate.
// One reader, so the draft's page, its forecast and the naming that holds its name until the cut
// agree on its number.

import { waitingIssueIds } from './queries.js';
import { formatReleaseVersion } from './version.js';
import type { VersionDecision } from './version-rule.js';
import { decideRosterVersion } from './version-store.js';
import { releaseRunsNamed } from './versions.js';

/**
 * The version a decision hands the draft. An undecided re-cut shows the version in question, and its
 * gate (`RELEASE_VERSION_UNDECIDED`) says why it cannot be cut yet; a line the rule refuses shows the
 * number it would have been, refused by its own gate at the cut.
 */
export function draftVersionOf(d: VersionDecision): string {
  return d.kind === 'exhausted' || d.kind === 'behind' ? formatReleaseVersion(d.next) : d.version;
}

/** The number the next cut takes: the version rule asked about the roster waiting at the gate. */
export async function nextDraftVersion(projectId: string): Promise<string> {
  return draftVersionOf(await decideRosterVersion(projectId, await waitingIssueIds(projectId)));
}

/** The draft's version, or null where nothing waits at the gate and so no release is drafted. */
export async function draftedVersion(projectId: string): Promise<string | null> {
  const ids = await waitingIssueIds(projectId);
  return ids.length === 0 ? null : draftVersionOf(await decideRosterVersion(projectId, ids));
}

/**
 * Each named version's release and whether it is still open: its run's, or, where no run has it yet,
 * the draft's, which is open until it ships (ISS-2283 c144: a hold on `0.90.0 shipped or aborted` counts
 * while 0.90.0 is still the draft).
 */
export async function releasesNamed(projectId: string, versions: readonly string[]) {
  const runs = await releaseRunsNamed(projectId, versions);
  const unrun = versions.filter((v) => !runs.some((r) => r.version === v));
  if (unrun.length === 0) return runs;
  const draft = await draftedVersion(projectId);
  const drafted = unrun.filter((v) => v === draft);
  return [...runs, ...drafted.map((version) => ({ version, state: 'draft', open: true }))];
}
