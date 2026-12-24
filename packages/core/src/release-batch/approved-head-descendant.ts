// A release's own promotion merge moves the deploy branch after the approval (ISS-2208: sidpeak 0.85.0,

import type { SourceHost } from '../integrations/source-host/types.js';

const MAX_MANIFEST_BYTES = 262_144;

const isChangelog = (path: string) => path === 'CHANGELOG.md' || path.startsWith('changelog.d/');
const isManifest = (path: string) => path === 'package.json' || path.endsWith('/package.json');

export type OwnReleaseDiff = { own: true; files: string[] } | { own: false; why: string };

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

export async function ownReleaseDiff(
  host: SourceHost,
  approved: string,
  head: string,
): Promise<OwnReleaseDiff> {
  const read = await host.compareFiles(approved, head);
  if ('why' in read) return { own: false, why: `the diff could not be read: ${read.why}` };
  if (read.status !== 'ahead') {
    return {
      own: false,
      why: `${head.slice(0, 7)} is ${read.status} of the approved commit, not a descendant`,
    };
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
    return {
      own: false,
      why: `${change.path} changed beyond the release's own changelog and version`,
    };
  }
  return { own: true, files };
}
