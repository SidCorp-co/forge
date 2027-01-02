import type { VersionStatus } from '@forge/contracts/releases';
import { LIVE_PIPELINE_RUN_STATUSES, type PipelineRunStatus } from '@forge/contracts/run-machine';
import { asc } from 'drizzle-orm';
import { db } from '../db/client.js';
import { inIds } from '../db/raw-sql.js';
import { rowsPerId } from '../db/read-memo.js';
import { type ReleaseAttemptRow, releaseAttempts } from '../db/schema-release-ledger.js';
import { type ReleaseRunRow, releaseRunsByVersion, supersededIdsIn } from '../pipeline/index.js';
import type { ApprovalView } from './approvals.js';
import { RELEASE_RECORD_SOURCE } from './claim-conflicts.js';
import { LANDED_VERIFICATION } from './landed-build.js';
import { compareReleaseVersions, parseReleaseVersion } from './version.js';

export async function versionRuns(
  projectId: string,
  version?: string,
  opts: { placing?: boolean } = {},
): Promise<ReleaseRunRow[]> {
  return (await releaseRunsByVersion(projectId, version, opts)).sort((a, b) =>
    byVersionDescending(a.version, b.version),
  );
}

// the column CHECK makes every stored version parse; one that did not would sort last rather
// than throw out of a read that lists releases.
function byVersionDescending(a: string, b: string): number {
  const [va, vb] = [parseReleaseVersion(a), parseReleaseVersion(b)];
  if (!va || !vb) return (va ? -1 : 0) + (vb ? 1 : 0);
  return compareReleaseVersions(vb, va);
}

export async function attemptsOf(runIds: readonly string[]): Promise<ReleaseAttemptRow[]> {
  // a run's attempts are its own: every project's asks are one read (ISS-1070 r6), in one order
  const rows = await rowsPerId(
    'releaseAttempts',
    runIds,
    (some) =>
      db
        .select()
        .from(releaseAttempts)
        .where(inIds(releaseAttempts.runId, some))
        .orderBy(asc(releaseAttempts.startedAt), asc(releaseAttempts.id)),
    (r) => r.runId,
  );
  return rows.sort(
    (a, b) =>
      a.startedAt.getTime() - b.startedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

const idsIn = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];

/**
 * The issues a release carries: the roster it was cut with, then each it closed afterwards
 * (`metadata.rosterClosed`), less each its finish or record could not close (`rosterUnclosed`, its residue) — the row its agent recorded that release as shipping
 * (`shipped-in.ts`) is that release's, though it was never on its roster, until a correction moves it
 * to the release that truly shipped it (`rosterSuperseded`, `shipped-in-correct.ts`, ISS-846).
 */
export const issueIdsOf = (meta: Record<string, unknown>): string[] => {
  const closed = idsIn(meta.rosterClosed);
  // a roster issue the finish could not close was not carried by that release (ISS-811)
  const unclosed = new Set(idsIn(meta.rosterUnclosed).filter((id) => !closed.includes(id)));
  const superseded = supersededIdsIn(meta);
  return [
    ...new Set([...idsIn(meta.issueIds).filter((id) => !unclosed.has(id)), ...closed]),
  ].filter((id) => !superseded.has(id));
};

/**
 * A release's residue: the roster issues it cut and shipped the landing of, but whose close it could
 * not make (`rosterUnclosed`, less those closed since). Not carried by it, yet its build holds their
 * landing (ISS-2276 c73).
 */
export const residueIdsOf = (meta: Record<string, unknown>): string[] => {
  const closed = new Set(idsIn(meta.rosterClosed));
  const superseded = supersededIdsIn(meta);
  return idsIn(meta.rosterUnclosed).filter((id) => !closed.has(id) && !superseded.has(id));
};

/**
 * The branch a recorded landing put its release on, where production does not deploy from that
 * branch; null for every other run. Such a release landed and nothing deployed it: no production
 * reading says production serves it (`recorded-landing.ts`), so it reads `landed`, never `shipped`.
 * `deploysFrom` is the branch the project's production environment deploys from, read from
 * its document; null where it declares none.
 */
export function landedOffProduction(
  metadata: Record<string, unknown>,
  deploysFrom: string | null,
  landingDelivers = false,
): string | null {
  if (landingDelivers) return null;
  if (metadata.source !== RELEASE_RECORD_SOURCE) return null;
  if (metadata.verification !== LANDED_VERIFICATION) return null;
  const branch = typeof metadata.branch === 'string' ? metadata.branch : null;
  if (branch === null) {
    throw new Error(
      `release record ${JSON.stringify(metadata.identity ?? null)} records a landing with no branch: a landing is recorded on the branch it landed on (recorded-landing.ts)`,
    );
  }
  return branch === deploysFrom ? null : branch;
}

/**
 * ISS-1835: where the project asks no release approval and names no branch production deploys from,
 * the landing is the delivery (owner ruling 2026-10-22, `release-view.ts:landedTurn`): a release
 * recorded landing there is shipped, not landed off production, and the newest is what serves.
 */
export function landingDelivers(approvalRequired: boolean, deploysFrom: string | null): boolean {
  return !approvalRequired && deploysFrom === null;
}

// a version's status is read from what the run recorded, in this order: a ship stamp is final (a recorded landing off production's branch reads landed), an open run is waiting on its approval or still at work, and a concluded run was aborted or failed
// on a project that requires approval, an open run nobody has asked for approval yet waits on it too: no production act is taken before one
export function versionStatus(
  run: Pick<ReleaseRunRow, 'status' | 'releasedAt' | 'metadata'>,
  latest: Pick<ApprovalView, 'decision'> | null,
  required = false,
  deploysFrom: string | null = null,
): VersionStatus {
  if (run.releasedAt) {
    return landedOffProduction(
      run.metadata,
      deploysFrom,
      landingDelivers(required, deploysFrom),
    ) === null
      ? 'shipped'
      : 'landed';
  }
  if (run.status === 'running' || run.status === 'paused') {
    if (latest && latest.decision === null) return 'awaiting_approval';
    if (!latest && required) return 'awaiting_approval';
    if (latest?.decision === 'returned') return 'returned';
    return 'in_progress';
  }
  if (run.metadata.abort) return 'aborted';
  return 'failed';
}

export async function releaseRunsNamed(projectId: string, versions: readonly string[]) {
  const runs = await Promise.all(
    versions.map(async (version) => {
      const [run] = await releaseRunsByVersion(projectId, version, { placing: true });
      if (!run) return [];
      const open =
        run.releasedAt === null &&
        LIVE_PIPELINE_RUN_STATUSES.includes(run.status as PipelineRunStatus);
      return [{ version, state: run.releasedAt ? 'released' : run.status, open }];
    }),
  );
  return runs.flat();
}
