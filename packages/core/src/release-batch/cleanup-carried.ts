// The cleanup landings a release carries, read off its run (REQ-158, ISS-2334): the run its cut named
// (`metadata.cleanup`, written at the cut) and the commits of the range its release run reported
// (`metadata.range`, `shipped-range.ts:recordRange`), which starts at the commit the release before it
// shipped, so nothing an earlier release shipped is listed as this one's.

import type { ReleaseCleanupCarried } from '@forge/contracts/releases';

const SHA = /^[0-9a-f]{40}$/i;

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Bag) : null;

function landingsOf(range: Bag | null): ReleaseCleanupCarried['landings'] {
  if (!range) {
    return {
      state: 'unread',
      why: 'its release run has not reported its range yet, so which commits it carries is not known',
    };
  }
  if (range.state !== 'read' || typeof range.base !== 'string') {
    return {
      state: 'unread',
      why: typeof range.why === 'string' ? range.why : 'its range could not be read',
    };
  }
  if (!Array.isArray(range.commits)) {
    return {
      state: 'unread',
      why: 'its range was reported without its commits, by a runner that predates them',
    };
  }
  const commits = range.commits.flatMap((c) => {
    const b = bag(c);
    return b && typeof b.sha === 'string' && SHA.test(b.sha)
      ? [{ sha: b.sha.toLowerCase(), subject: typeof b.subject === 'string' ? b.subject : '' }]
      : [];
  });
  return { state: 'read', since: range.base, commits };
}

/** The cleanup run a release's cut named and the landings its range carries; null where it named none. */
export function cleanupCarriedOf(metadata: unknown): ReleaseCleanupCarried | null {
  const m = bag(metadata);
  const c = bag(m?.cleanup);
  if (!c || typeof c.run !== 'string' || typeof c.branch !== 'string' || typeof c.head !== 'string')
    return null;
  return { run: c.run, branch: c.branch, head: c.head, landings: landingsOf(bag(m?.range)) };
}
