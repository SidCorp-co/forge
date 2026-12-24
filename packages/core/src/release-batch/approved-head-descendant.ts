// A release's own promotion merge moves the deploy branch after the approval (ISS-2208: sidpeak 0.85.0,
// approved at the staging head, master moved to the v0.85.0 merge whose diff was changelog and versions only).
// The head the deploy builds is accepted over the approved commit only where it is a descendant of it and
// everything between them is the release's own bookkeeping; any other change is still a head nobody approved.

import type { SourceHost } from '../integrations/source-host/types.js';

const MAX_MANIFEST_BYTES = 262_144;

/** Files a release's own cut writes: the changelog and its fragments. */
const isChangelog = (path: string) => path === 'CHANGELOG.md' || path.startsWith('changelog.d/');
const isManifest = (path: string) => path === 'package.json' || path.endsWith('/package.json');

export type OwnReleaseDiff =
  | { own: true; files: string[] }
  | { own: false; why: string };

/** A manifest with its `version` set aside: the rest of it is a dependency or script a release does not write. */
async function manifestWithoutVersion(host: SourceHost, path: string, ref: string) {
  const text = await host.readFile(path, ref, MAX_MANIFEST_BYTES);
  if (typeof text !== 'string') return null;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    delete parsed.version;
    return JSON.stringify(parsed);
  } catch {
    return undefined;
  }
}

/** Whether `head` is `approved` plus the release's own changelog and version bumps, and nothing else. */
export async function ownReleaseDiff(
  host: SourceHost,
  approved: string,
  head: string,
): Promise<OwnReleaseDiff> {
  const read = await host.compareFiles(approved, head);
  if ('why' in read) return { own: false, why: `the diff could not be read: ${read.why}` };
  if (read.status !== 'ahead') {
    return { own: false, why: `${head.slice(0, 7)} is ${read.status} of the approved commit, not a descendant` };
  }
  const files = read.changes.map((c) => c.path).sort();
  for (const change of read.changes) {
    if (isChangelog(change.path)) continue;
    if (isManifest(change.path) && change.change === 'changed') {
      const [before, after] = await Promise.all([
        manifestWithoutVersion(host, change.path, approved),
        manifestWithoutVersion(host, change.path, head),
      ]);
      if (typeof before === 'string' && before === after) continue;
    }
    return { own: false, why: `${change.path} changed beyond the release's own changelog and version` };
  }
  return { own: true, files };
}
