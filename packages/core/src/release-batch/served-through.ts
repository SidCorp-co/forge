// ISS-1823 (FB-1117, adminhub-api 0.2.0; forge-plugin 3.36.731..3.39.0): a landed release whose work
// production's branch already took through a later release read as waiting on its master or owner
// for weeks, because the one reading (`released-line.ts:releasedLineOf`, `servedThrough`) places a
// landed release only where the line exists and the live release stamped no earlier. The facts core
// already holds say it without a line: a later release production's branch took (stamped later, at a
// higher version) names every issue the landed one carries, or each issue's own merge mark landed on
// that branch no later than a later release stamped. Nothing is asked of anyone, and nothing is
// read from the host.

import type { ReleaseFacts } from './release-facts.js';
import { compareReleaseVersions, parseReleaseVersion } from './version.js';

/** The part of a release read this turn needs: its version, its stamp and the issues it carries. */
export interface LandedPart {
  version: string;
  releasedAt: Date | null;
  issueIds: readonly string[];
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
  const later = read.releases
    .flatMap((r) => {
      const v = parseReleaseVersion(r.version);
      return v && r.at.getTime() > at && compareReleaseVersions(v, own) > 0 ? [{ r, v }] : [];
    })
    .sort((a, b) => compareReleaseVersions(a.v, b.v));
  if (later.length === 0) return null;
  const covered = p.issueIds.every((id) => {
    if (later.some(({ r }) => r.issueIds.some((i) => i.toLowerCase() === id.toLowerCase()))) {
      return true;
    }
    const merged = facts.issues.get(id)?.merged;
    return (
      read.deploysFrom !== null &&
      merged?.at != null &&
      merged.target === read.deploysFrom &&
      later.some(({ r }) => r.at.getTime() >= (merged.at as Date).getTime())
    );
  });
  return covered ? (later[later.length - 1]?.r.version ?? null) : null;
}
