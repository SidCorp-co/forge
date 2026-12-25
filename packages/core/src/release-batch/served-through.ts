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
  /** Each issue a release names, lower-cased, to the releases naming it. */
  namedBy: Map<string, IndexedRelease[]>;
}

// one index per production read: a list read asks this of every landed release, and parsing and
// sorting every release again for each was the list's largest allocation (ISS-2299)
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
 * null where none does: no later release, an empty roster (nothing to say), or an issue neither a
 * later release names nor landed on production's branch before one stamped.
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
    const merged = facts.issues.get(id)?.merged;
    return (
      read.deploysFrom !== null &&
      merged?.at != null &&
      merged.target === read.deploysFrom &&
      latestAt >= merged.at.getTime()
    );
  });
  return covered ? highest.version : null;
}
