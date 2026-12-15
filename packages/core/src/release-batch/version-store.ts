// Where a release's version lives, and the only writer of it (ADR 0011).
//
// A version names a RELEASE, not an attempt. The first cut of a roster claims a version; every
// re-cut of the same roster wears it again until it ships, unless something outside Forge already
// carries it — a pushed tag, a release commit, a published artifact, a notice sent — and then the
// next attempt takes a new version and records why, naming the carrier. Which version is the rule's
// (`version-rule.ts:decideVersion`); this module reads the runs it decides over and writes the
// answer. `currentReleaseVersion` answers what is SERVING: among the runs whose ship stamp is set,
// because `cancelConcludedRun` flips a `completed` run to `cancelled` while its bytes are still live,
// the highest version, never the stamp written last (`servingRelease`). The
// partial unique index `pipeline_runs_release_version_uq` is only the backstop.

import { type SQL, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { perProjectRead } from '../db/read-memo.js';
import { lockXact } from '../lib/advisory-lock.js';
import { stampReleaseVersion, writeRunMetadata } from '../pipeline/index.js';
import { approvalRequired, readProjectDocument, readReleasePath } from '../project-config/index.js';
import { RELEASE_RECORD_SOURCE } from './claim-conflicts.js';
import { blockerRefusal, refuseRelease } from './refuse.js';
import {
  compareReleaseVersions,
  formatReleaseVersion,
  isStorableReleaseVersion,
  type PrereleaseLine,
  parseReleaseVersion,
  RELEASE_VERSION_SHAPE,
  type ReleaseVersion,
} from './version.js';
import {
  cutRecordOf,
  decideVersion,
  highestClaimed,
  type LineageRun,
  lineageOf,
  predecessorOf,
  type VersionCutRecord,
  type VersionDecision,
} from './version-rule.js';
import { landedOffProduction, landingDelivers } from './versions.js';

/** Allocation is serialized per project, so a second writer of the column is refused, not retried. */
const versionConflict = (projectId: string, version: string) =>
  refuseRelease(
    'RELEASE_VERSION_CONFLICT',
    `${version} could not be cut for project ${projectId}: the row already carried a version, or ` +
      'another release on this project still wears that number. Allocation is serialized per ' +
      'project, so this means a writer other than `cutReleaseVersion` set ' +
      '`pipeline_runs.release_version`. Nothing was cut.',
  );

/**
 * Serialize allocation per project for the transaction, so two cuts queue rather than race. Every
 * writer of what the rule reads off an ended attempt — what carries its version — takes it too
 * (`carried.ts`), so a cut never decides on a carrier reading a declaration is about to change.
 */
export async function lockProjectVersions(tx: Tx, projectId: string): Promise<void> {
  await lockXact(tx, 'releaseVersion', projectId);
}

/** The same lock, for a writer that holds a run id: taken before any lock on the run's row. */
export async function lockRunVersions(tx: Tx, runId: string): Promise<void> {
  const rows = await tx.execute<{ project_id: string }>(
    sql`SELECT project_id FROM pipeline_runs WHERE id = ${runId}`,
  );
  const projectId = rows[0]?.project_id;
  if (projectId) await lockProjectVersions(tx, projectId);
}

const idsIn = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];

/**
 * Every versioned release run of the project the rule decides over, `except` the one being cut: a
 * release batch's, and a recorded release's — a landing (`recorded-landing.ts:recordLanding`) or a
 * release performed by hand (`recorded.ts:recordPerformedRelease`) — which takes the next version as
 * any release does, so none of them hands out one number twice.
 */
export async function readLineageRuns(
  executor: Pick<Tx, 'execute'>,
  projectId: string,
  except: string | null = null,
): Promise<LineageRun[]> {
  // a read request asks it from the version decision and the lineage both, and a read across
  // projects for each project: one statement for all of them (`db/read-memo.ts:perProjectRead`)
  if (executor === db && except === null) {
    return perProjectRead(
      'release-lineage-runs',
      projectId,
      (ids) =>
        lineageRows(
          db,
          sql`r.project_id IN (${sql.join(
            ids.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
        ),
      (r) => r.projectId,
      (rows) => rows.map(({ projectId: _, ...r }) => r),
    );
  }
  const rows = await lineageRows(
    executor,
    sql`r.project_id = ${projectId} AND (${except}::uuid IS NULL OR r.id <> ${except}::uuid)`,
  );
  return rows.map(({ projectId: _, ...r }) => r);
}

/** One release run as the rule reads it, or null where `runId` is no versioned release run. */
export async function readLineageRun(
  executor: Pick<Tx, 'execute'>,
  runId: string,
): Promise<LineageRun | null> {
  const [row] = await lineageRows(executor, sql`r.id = ${runId}`);
  if (!row) return null;
  const { projectId: _, ...run } = row;
  return run;
}

/** The release runs `where` names, oldest cut first within each project. */
async function lineageRows(
  executor: Pick<Tx, 'execute'>,
  where: SQL,
): Promise<(LineageRun & { projectId: string })[]> {
  const rows = await executor.execute<{
    id: string;
    project_id: string;
    release_version: string;
    status: string;
    started_at: Date | string;
    finished_at: Date | string | null;
    release_released_at: Date | string | null;
    metadata: Record<string, unknown> | null;
    reached_box: boolean;
    has_job: boolean;
  }>(sql`
    SELECT r.id, r.project_id, r.release_version, r.status, r.started_at, r.finished_at, r.release_released_at, r.metadata,
           EXISTS (SELECT 1 FROM jobs j WHERE j.pipeline_run_id = r.id
                     AND (j.dispatched_at IS NOT NULL OR j.held_by IS NOT NULL)) AS reached_box,
           EXISTS (SELECT 1 FROM jobs j WHERE j.pipeline_run_id = r.id) AS has_job
    FROM pipeline_runs r
    WHERE ${where}
      AND r.release_version IS NOT NULL
      AND r.metadata ->> 'source' IN ('release-batch', ${RELEASE_RECORD_SOURCE})
    ORDER BY r.project_id, r.started_at, r.id
  `);
  return rows.map((r) => {
    const metadata = r.metadata ?? {};
    return {
      id: r.id,
      projectId: r.project_id,
      version: r.release_version,
      startedAt: new Date(r.started_at),
      status: r.status,
      releasedAt: r.release_released_at === null ? null : new Date(r.release_released_at),
      endedAt: r.finished_at === null ? null : new Date(r.finished_at),
      roster: idsIn(metadata.issueIds),
      reachedBox: r.reached_box,
      hasJob: r.has_job,
      metadata,
    };
  });
}

/** Every release's attempts on this project, as the read model shows them. */
export async function readLineage(projectId: string) {
  const runs = await readLineageRuns(db, projectId);
  return { runs, ...lineageOf(runs) };
}

export async function releaseLineOf(projectId: string): Promise<PrereleaseLine | null> {
  const declared = (await readProjectDocument(projectId))?.document.release?.prerelease;
  const of = declared ? parseReleaseVersion(declared.of) : null;
  return declared && of ? { of, label: declared.label } : null;
}

/** The version a cut of `roster` would wear now, and how it was decided. Reads only. */
export async function decideRosterVersion(
  projectId: string,
  roster: readonly string[],
): Promise<VersionDecision> {
  const [runs, line] = await Promise.all([
    readLineageRuns(db, projectId),
    releaseLineOf(projectId),
  ]);
  return decideVersion(runs, roster, line);
}

/** One release whose ship stamp is set (`pipeline_runs.release_released_at`), as the serving rule reads it. */
export interface StampedRelease {
  runId: string;
  version: string;
  /** When its row was stamped shipped: for a recorded release, when the record was written. */
  at: Date;
  /** When its run was cut (`pipeline_runs.started_at`), from which it claims what it carries. */
  openedAt: Date;
  metadata: Record<string, unknown>;
}

/**
 * Every release of the project whose ship stamp is set, in stamp order (oldest first). Read once per
 * read request: the serving release and the released line both ask it, and a read across projects
 * asks both for every project, once for all of them (`db/read-memo.ts:perProjectRead`).
 */
export function readStampedReleases(projectId: string): Promise<StampedRelease[]> {
  return perProjectRead(
    'stampedReleases',
    projectId,
    (ids) =>
      db
        .execute<{
          id: string;
          project_id: string;
          release_version: string;
          release_released_at: Date | string;
          started_at: Date | string;
          metadata: Record<string, unknown> | null;
        }>(sql`
        SELECT r.id, r.project_id, r.release_version, r.release_released_at, r.started_at, r.metadata
        FROM pipeline_runs r
        WHERE r.project_id IN (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
          AND r.release_version IS NOT NULL
          AND r.release_released_at IS NOT NULL
        ORDER BY r.project_id, r.release_released_at ASC, r.id ASC
      `)
        .then((rows) => [...rows]),
    (r) => r.project_id,
    (rows) =>
      rows.map((r) => ({
        runId: r.id,
        version: r.release_version,
        at: new Date(r.release_released_at),
        openedAt: new Date(r.started_at),
        metadata: r.metadata ?? {},
      })),
  );
}

/**
 * The release production serves, among `stamped` (ISS-907, FB-481): the highest version by release
 * order (`version.ts:compareReleaseVersions`, so `0.4.0-dev.10` outranks `0.4.0-dev.9` and a
 * prerelease sits below the release it previews), never the one stamped last. A stamp on a recorded
 * release is when its record was written, so a backfill of an older version written after a newer one
 * would otherwise displace it. A landing recorded on a branch production does not deploy from deployed
 * nothing, so it is never the answer (`versions.ts:landedOffProduction`). Every reader of "current"
 * asks this, and nothing else: `currentReleaseVersion` and `released-line.ts:releasedLineOf`.
 */
export function servingRelease<T extends Pick<StampedRelease, 'version' | 'metadata'>>(
  stamped: readonly T[],
  deploysFrom: string | null,
  landingDelivers = false,
): T | null {
  let best: { row: T; parsed: ReleaseVersion } | null = null;
  for (const row of stamped) {
    if (landedOffProduction(row.metadata, deploysFrom, landingDelivers) !== null) continue;
    const parsed = parseReleaseVersion(row.version);
    // `pipeline_runs_release_version_chk` holds the column to this shape, so a miss is a broken row
    if (!parsed) {
      throw new Error(
        `release ${JSON.stringify(row.version)} is stamped shipped and is no release version (${RELEASE_VERSION_SHAPE}): pipeline_runs_release_version_chk should have refused it`,
      );
    }
    if (!best || compareReleaseVersions(parsed, best.parsed) > 0) best = { row, parsed };
  }
  return best?.row ?? null;
}

/**
 * The version production serves (`servingRelease`). A project whose document declares no production
 * environment has nothing serving production that Forge read, so none, unless its landing is the
 * delivery (`versions.ts:landingDelivers`, ISS-1835): then the newest landed release serves.
 */
export async function currentReleaseVersion(projectId: string): Promise<string | null> {
  const read = await readReleasePath(projectId);
  const production = read.ok ? read.path.production : null;
  const deploysFrom = production?.declaration.deploysFrom ?? null;
  // ISS-1835: with no approval asked and no branch production deploys from, the landing is the delivery
  const delivers = read.ok && landingDelivers(await approvalRequired(projectId), deploysFrom);
  if (!production && !delivers) return null;
  const stamped = await readStampedReleases(projectId);
  return servingRelease(stamped, deploysFrom, delivers)?.version ?? null;
}

/** The details `RELEASE_VERSION_UNDECIDED` is composed from, at every door that reads it. */
export function undecidedDetails(
  projectId: string,
  d: Extract<VersionDecision, { kind: 'undecided' }>,
  chain: readonly LineageRun[],
): Record<string, unknown> {
  const at = chain.findIndex((r) => r.id === d.silent.id);
  return {
    projectId,
    version: d.version,
    runId: d.silent.id,
    attempt: at === -1 ? d.attempt - 1 : at + 1,
  };
}

/** Every attempt of the release `run` belongs to, first first. */
function chainOf(runs: readonly LineageRun[], run: LineageRun): LineageRun[] {
  const { headOf, attemptsOf } = lineageOf(runs);
  return attemptsOf.get(headOf.get(run.id)?.id ?? run.id) ?? [run];
}

/** A decision that names no version to wear, refused by its own rule's name. Nothing is cut. */
function refuseDecision(
  projectId: string,
  d: Exclude<VersionDecision, { kind: 'first' | 'reused' | 'bumped' }>,
  runs: readonly LineageRun[],
): never {
  if (d.kind === 'undecided') {
    throw blockerRefusal(
      'RELEASE_VERSION_UNDECIDED',
      undecidedDetails(projectId, d, chainOf(runs, d.recutOf)),
    );
  }
  if (d.kind === 'exhausted') {
    throw refuseRelease(
      'RELEASE_VERSION_EXHAUSTED',
      `the next version for project ${projectId} would be ${formatReleaseVersion(d.next)}, and a ` +
        'release version holds at most nine digits per component. Nothing was cut. Raise the ' +
        'major digit by hand on the next release row to start a fresh sequence.',
    );
  }
  // A prerelease line declared below what this project already claimed would hand out a lower
  // version after a higher one; the line is the operator's to raise, never skipped forward here.
  throw refuseRelease(
    'RELEASE_VERSION_LINE_BEHIND',
    `the next version for project ${projectId} would be ${formatReleaseVersion(d.next)}, and this ` +
      `project already claimed ${formatReleaseVersion(d.highest)}. Nothing was cut. Raise ` +
      '`release.prerelease.of` in the project document to the release the line now previews.',
  );
}

interface CutReleaseVersionArgs {
  runId: string;
  projectId: string;
  /** The roster the run was cut with: what decides whether this is a re-cut. */
  issueIds: readonly string[];
  /** The version the agent names at the cut, in the stored shape (`givenVersionOrRefuse`); null or
   *  absent, the rule decides (ISS-1034). */
  given?: string | null;
}

/**
 * The only writer of `pipeline_runs.release_version`. Called on the executor that inserted the
 * release row, so no committed release row ever exists without a version; the rule it was given is
 * written beside it (`metadata.versionCut`) in the same unit, so the page reads why, never guesses.
 * A version the agent names is worn as `given` (ISS-1034), unless it is the very version the rule
 * reuses for this re-cut, which is recorded as the reuse it is.
 */
export async function cutReleaseVersion(tx: Tx, args: CutReleaseVersionArgs): Promise<string> {
  const { runId, projectId, issueIds } = args;
  await lockProjectVersions(tx, projectId);

  const [runs, line] = await Promise.all([
    readLineageRuns(tx, projectId, runId),
    releaseLineOf(projectId),
  ]);
  const decision = decideVersion(runs, issueIds, line);
  const given = args.given ?? null;
  if (given !== null && !(decision.kind === 'reused' && decision.version === given)) {
    await refuseUnwearable(tx, { runId, projectId, version: given, at: 'cut', runs });
    const pred = predecessorOf(runs, issueIds, null, null);
    return wearGiven(tx, {
      runId,
      projectId,
      version: given,
      recutOf: pred,
      attempt: pred ? chainOf(runs, pred).length + 1 : 1,
    });
  }
  if (decision.kind !== 'first' && decision.kind !== 'reused' && decision.kind !== 'bumped') {
    refuseDecision(projectId, decision, runs);
  }
  const { version } = decision;
  if (!(await stampReleaseVersion(runId, version, tx))) throw versionConflict(projectId, version);
  await writeRunMetadata(runId, { merge: { versionCut: cutRecordOf(decision) }, touch: false }, tx);
  return version;
}

/** `v1.31.1` or `1.31.1`, as an agent names the release it shipped, in the stored shape; null where
 *  it is no release version. */
export function givenReleaseVersion(text: string): string | null {
  const parsed = parseReleaseVersion(text.trim().replace(/^v/i, ''));
  return parsed && isStorableReleaseVersion(parsed) ? formatReleaseVersion(parsed) : null;
}

/** A version an agent sent, in the stored shape, or refused by name with the shape that is valid. */
export function givenVersionOrRefuse(sent: string): string {
  const version = givenReleaseVersion(sent);
  if (!version) {
    throw refuseRelease(
      'RELEASE_VERSION_SHAPE',
      `\`${sent}\` is no release version: send ${RELEASE_VERSION_SHAPE}, with or without a leading \`v\`.`,
      '/version',
    );
  }
  return version;
}

/**
 * The one check on a version an agent names, at both doors that take one (ISS-1034). Another release
 * of the project still wearing it is refused at either. At a cut it must also stand above the highest
 * version the project claimed (`version-rule.ts:highestClaimed`, what the rule's own 'behind' reads),
 * so a cut never moves the version backwards. A record is not held to that: it names what shipped,
 * which may be older than what was claimed since, and the serving rule reads the highest anyway
 * (`servingRelease`).
 */
async function refuseUnwearable(
  tx: Tx,
  args: {
    runId: string;
    projectId: string;
    version: string;
    at: 'record' | 'cut';
    /** The lineage the cut decided over, the new run excluded; a record reads none. */
    runs?: readonly LineageRun[];
  },
): Promise<void> {
  const { runId, projectId, version, at } = args;
  const worn = await tx.execute<{ id: string }>(sql`
    SELECT id FROM pipeline_runs
    WHERE project_id = ${projectId} AND release_version = ${version} AND id <> ${runId}
      AND (release_released_at IS NOT NULL OR status NOT IN ('cancelled', 'failed'))
    LIMIT 1
  `);
  if (at === 'record') {
    if (worn[0]) {
      throw refuseRelease(
        'RELEASE_RECORD_VERSION_TAKEN',
        `release ${version} is already on record for this project (run ${worn[0].id}): record this release under the version it shipped as.`,
        '/version',
      );
    }
    return;
  }
  const highest = highestClaimed(args.runs ?? []);
  const above = highest
    ? ` above ${formatReleaseVersion(highest)}, the highest it has claimed,`
    : '';
  if (worn[0]) {
    throw refuseRelease(
      'RELEASE_CUT_VERSION_TAKEN',
      `release ${version} is already worn by another release of this project (run ${worn[0].id}), so a cut cannot wear it. Nothing was cut. Send a version${above} or send no \`version\` and Forge cuts the next one.`,
      '/version',
    );
  }
  const given = parseReleaseVersion(version);
  if (highest && given && compareReleaseVersions(given, highest) <= 0) {
    throw refuseRelease(
      'RELEASE_CUT_VERSION_BEHIND',
      `${version} is not above ${formatReleaseVersion(highest)}, the highest version this project has claimed, and a release version never goes backwards. Nothing was cut. Send a version above ${formatReleaseVersion(highest)}, or send no \`version\` and Forge cuts the next one.`,
      '/version',
    );
  }
}

/** The version an agent named, written on the run with the rule it was given: `given`. */
async function wearGiven(
  tx: Tx,
  args: {
    runId: string;
    projectId: string;
    version: string;
    /** The attempt a cut re-cuts, where it re-cuts one: the given version moves its release off `from`. */
    recutOf: LineageRun | null;
    attempt: number;
  },
): Promise<string> {
  const { runId, projectId, version, recutOf } = args;
  if (!(await stampReleaseVersion(runId, version, tx))) throw versionConflict(projectId, version);
  const given: VersionCutRecord = {
    decided: 'given',
    recutOf: recutOf?.id ?? null,
    from: recutOf?.version ?? null,
    attempt: args.attempt,
    carriers: [],
    line: null,
    takenBy: null,
    overtakenBy: null,
  };
  await writeRunMetadata(runId, { merge: { versionCut: given }, touch: false }, tx);
  return version;
}

/**
 * Write the version an agent says it released onto a recorded release (owner, 2026-11-01: a release
 * is the agent's record under an explicit version). Forge decides nothing here: it refuses a version
 * another release of this project still wears, by name, and keeps the agent's number otherwise.
 */
export async function takeGivenVersion(
  tx: Tx,
  args: { runId: string; projectId: string; version: string },
): Promise<string> {
  const { runId, projectId, version } = args;
  await lockProjectVersions(tx, projectId);
  await refuseUnwearable(tx, { runId, projectId, version, at: 'record' });
  return wearGiven(tx, { runId, projectId, version, recutOf: null, attempt: 1 });
}
