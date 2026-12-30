// ISS-1823 (FB-1117, adminhub-api 0.2.0; forge-plugin 3.36.731..3.39.0): a landed release whose work
// production's branch already took through a later release read as waiting on its master or owner
// for weeks, because the one reading (`released-line.ts:releasedLineOf`, `servedThrough`) places a
// landed release only where the line exists and the live release stamped no earlier. The facts core
// already holds say it without a line: a later release production's branch took (stamped later, at a
// higher version) names every issue the landed one carries, or each issue's own merge mark landed on
// that branch no later than a later release stamped. Nothing is asked of anyone, and nothing is
// read from the host.

import type { ReleaseFacts } from './release-facts.js';
import { compareReleaseVersions, parseReleaseVersion, type ReleaseVersion } from './version.js';

/** The part of a release read this turn needs: its version, its stamp and the issues it carries. */
export interface LandedPart {
  version: string;
  releasedAt: Date | null;
  issueIds: readonly string[];
}

interface IndexedRelease {
  version: string;
  parsed: ReleaseVersion;
  at: number;
}

interface ReleaseIndex {
  releases: IndexedRelease[];
  namedBy: Map<string, IndexedRelease[]>;
}

const indexes = new WeakMap<object, ReleaseIndex>();

function indexOf(releases: NonNullable<ReleaseFacts['production']>['releases']): ReleaseIndex {
  const held = indexes.get(releases);
  if (held) return held;
  const index: ReleaseIndex = { releases: [], namedBy: new Map() };
  for (const r of releases) {
    const parsed = parseReleaseVersion(r.version);
    if (!parsed) continue;
    const entry = { version: r.version, parsed, at: r.at.getTime() };
    index.releases.push(entry);
    for (const id of r.issueIds) {
      const key = id.toLowerCase();
      const named = index.namedBy.get(key);
      if (named) named.push(entry);
      else index.namedBy.set(key, [entry]);
    }
  }
  indexes.set(releases, index);
  return index;
}

/**
 * The highest later release production's branch took through which a landed release is served, or
 * null where none does: no later release, an empty roster (nothing to say), or an issue no later
 * release names, still open or landed off production's branch, or landed after every later one stamped.
 */
export function laterCarrierOf(
  p: LandedPart,
  facts: Pick<ReleaseFacts, 'production' | 'issues'>,
): string | null {
  const read = facts.production;
  const own = parseReleaseVersion(p.version);
  if (!read || !p.releasedAt || !own || p.issueIds.length === 0) return null;
  const at = p.releasedAt.getTime();
  const index = indexOf(read.releases);
  const isLater = (r: IndexedRelease) => r.at > at && compareReleaseVersions(r.parsed, own) > 0;
  let highest: IndexedRelease | null = null;
  let latestAt = Number.NEGATIVE_INFINITY;
  for (const r of index.releases) {
    if (!isLater(r)) continue;
    if (!highest || compareReleaseVersions(r.parsed, highest.parsed) >= 0) highest = r;
    latestAt = Math.max(latestAt, r.at);
  }
  if (!highest) return null;
  const covered = p.issueIds.every((id) => {
    if (index.namedBy.get(id.toLowerCase())?.some(isLater)) return true;
    const issue = facts.issues.get(id);
    const merged = issue?.merged;
    if (merged?.at == null || latestAt < merged.at.getTime()) return false;
    // ISS-2279 c46: a closed issue landed before a later shipped release is that release's to carry
    return (
      issue?.status === 'closed' ||
      (read.deploysFrom !== null && merged.target === read.deploysFrom)
    );
  });
  return covered ? highest.version : null;
}
