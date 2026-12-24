// The releases a release page reads as `shipped` (`versions.ts:versionStatus`): the one read the
// shipped-in doors (`shipped-in.ts:shippableRelease`) and the roster-corrections door share with the
// page, so a version a release record wrote and the page reads shipped is never refused as unknown
// (ISS-2179). A release-batch run and a release record both qualify; a commit is optional here, kept
// where the run has one whole (`shipped-releases.ts` keeps its own, stricter read for the readers
// that compare commits).

import { releaseRunsByVersion } from '../pipeline/index.js';
import { approvalRequired } from '../project-config/index.js';
import { deploysFromOf } from './release-held-facts.js';
import { versionStatus } from './versions.js';

export interface ShippedVersion {
  runId: string;
  version: string;
  cutAt: Date;
  /** The whole commit the release names, or null where it names none (a record's is the agent's evidence, optional). */
  commit: string | null;
}

const WHOLE = /^[0-9a-f]{40}$/i;

/** Every release the page reads `shipped`, oldest first, or just `version`. */
export async function shippedVersions(
  projectId: string,
  version?: string,
): Promise<ShippedVersion[]> {
  const [runs, required, deploysFrom] = await Promise.all([
    releaseRunsByVersion(projectId, version),
    approvalRequired(projectId),
    deploysFromOf(projectId),
  ]);
  return runs
    .filter((r) => versionStatus(r, null, required, deploysFrom) === 'shipped')
    .map((r) => {
      const finish = (r.metadata.finish ?? {}) as Record<string, unknown>;
      const named = [finish.commit, r.metadata.commit].find(
        (c): c is string => typeof c === 'string' && WHOLE.test(c.trim()),
      );
      return {
        runId: r.id,
        version: r.version,
        cutAt: r.startedAt,
        commit: named ? named.trim().toLowerCase() : null,
      };
    })
    .sort((a, b) => a.cutAt.getTime() - b.cutAt.getTime());
}
