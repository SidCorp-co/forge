// A version names a RELEASE, not an attempt: re-cuts of a roster wear it again until it ships, unless something outside Forge already carries it (tag, commit, artifact, notice).

import { TECHNICAL_ISSUE_KINDS } from '@forge/contracts/issue-vocabulary';
import type { ReleaseBump, ReleaseVersionChoice } from '@forge/contracts/releases';
import { sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { activeIssuePrefix, waitingRows } from '../issues/index.js';
import { lockXact } from '../lib/advisory-lock.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import {
  isReleaseSourceRun,
  type ReleaseReadRun,
  releaseReadRuns,
  releaseReadRunsWhere,
  stampReleaseVersion,
  writeRunMetadata,
} from '../pipeline/index.js';
import { approvalRequired, readProjectDocument, readReleasePath } from '../project-config/index.js';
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
  type RosterBump,
  type VersionCutRecord,
  type VersionDecision,
} from './version-rule.js';
import { landedOffProduction, landingDelivers } from './versions.js';

const versionConflict = (projectId: string, version: string) =>
  refuseRelease(
    'RELEASE_VERSION_CONFLICT',
    `${version} could not be cut for project ${projectId}: the row already carried a version, or ` +
      'another release on this project still wears that number. Allocation is serialized per ' +
      'project, so this means a writer other than `cutReleaseVersion` set ' +
      '`pipeline_runs.release_version`. Nothing was cut.',
  );

// every writer of what the rule reads off an ended attempt takes it too, so a cut never decides on a carrier reading a declaration is about to change
export async function lockProjectVersions(tx: Tx, projectId: string): Promise<void> {
  await lockXact(tx, 'releaseVersion', projectId);
}

export async function lockRunVersions(tx: Tx, runId: string): Promise<void> {
  const rows = await tx.execute<{ project_id: string }>(
    sql`SELECT project_id FROM pipeline_runs WHERE id = ${runId}`,
  );
  const projectId = rows[0]?.project_id;
  if (projectId) await lockProjectVersions(tx, projectId);
}

const idsIn = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];

export async function readLineageRuns(
  executor: Pick<Tx, 'execute'>,
  projectId: string,
  except: string | null = null,
): Promise<LineageRun[]> {
  const runs =
    executor === db && except === null
      ? await releaseReadRuns(projectId)
      : await releaseReadRunsWhere(
          executor,
          sql`r.project_id = ${projectId} AND (${except}::uuid IS NULL OR r.id <> ${except}::uuid)`,
        );
  return runs.filter(isReleaseSourceRun).map(lineageRunOf);
}

export async function readLineageRun(
  executor: Pick<Tx, 'execute'>,
  runId: string,
): Promise<LineageRun | null> {
  const [run] = (await releaseReadRunsWhere(executor, sql`r.id = ${runId}`)).filter(
    isReleaseSourceRun,
  );
  return run ? lineageRunOf(run) : null;
}

function lineageRunOf(r: ReleaseReadRun): LineageRun {
  return {
    id: r.id,
    version: r.version,
    startedAt: r.startedAt,
    status: r.status,
    releasedAt: r.releasedAt,
    endedAt: r.endedAt,
    roster: idsIn(r.metadata.issueIds),
    reachedBox: r.reachedBox,
    hasJob: r.hasJob,
    metadata: r.metadata,
  };
}

export async function readLineage(projectId: string) {
  const runs = await readLineageRuns(db, projectId);
  return { runs, ...lineageOf(runs) };
}

export async function releaseLineOf(projectId: string): Promise<PrereleaseLine | null> {
  const declared = (await readProjectDocument(projectId))?.document.release?.prerelease;
  const of = declared ? parseReleaseVersion(declared.of) : null;
  return declared && of ? { of, label: declared.label } : null;
}

const FIX_KINDS: ReadonlySet<string> = new Set(TECHNICAL_ISSUE_KINDS);
const NAMED_AT_MOST = 5;

interface IssueKind {
  iss_seq: number | null;
  category: string | null;
}

async function issueKindsOf(
  executor: Pick<Tx, 'execute'>,
  projectId: string,
  roster: readonly string[],
): Promise<Map<string, IssueKind>> {
  const read = async (ids: readonly string[]) => {
    const found = (await executor.execute(sql`
      SELECT id::text AS id, iss_seq, category FROM issues
       WHERE id IN (${sql.join(
         ids.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})
    `)) as unknown as Array<IssueKind & { id: string }>;
    return new Map(found.map(({ id, ...kind }) => [id.toLowerCase(), kind]));
  };
  const ids = roster.map((id) => id.toLowerCase());
  if (executor !== db) return read(ids);
  const kinds = new Map<string, IssueKind>();
  for (const r of await waitingRows(projectId)) {
    const id = r.id.toLowerCase();
    if (ids.includes(id)) kinds.set(id, { iss_seq: r.issSeq, category: r.category });
  }
  const rest = ids.filter((id) => !kinds.has(id));
  if (rest.length > 0) for (const [id, k] of await read(rest)) kinds.set(id, k);
  return kinds;
}

export async function rosterBumpOf(
  executor: Pick<Tx, 'execute'>,
  projectId: string,
  roster: readonly string[],
  given: ReleaseBump | null = null,
): Promise<RosterBump> {
  if (given) return { bump: given, why: `the cut named a ${given} step` };
  if (roster.length === 0) return { bump: 'minor', why: 'the roster is empty' };
  const [kinds, prefix] = await Promise.all([
    issueKindsOf(executor, projectId, roster),
    activeIssuePrefix(projectId),
  ]);
  const rows = [...kinds.values()].sort((x, y) => (x.iss_seq ?? 0) - (y.iss_seq ?? 0));
  const said = (r: { iss_seq: number | null; category: string | null }) =>
    `${r.iss_seq === null ? 'an issue' : formatIssueRef(prefix, r.iss_seq)} (${r.category ?? 'no kind'})`;
  const named = (list: typeof rows) =>
    list.slice(0, NAMED_AT_MOST).map(said).join(', ') +
    (list.length > NAMED_AT_MOST ? ` and ${list.length - NAMED_AT_MOST} more` : '');
  const other = rows.filter((r) => r.category === null || !FIX_KINDS.has(r.category));
  if (rows.length > 0 && other.length === 0) {
    return { bump: 'patch', why: `every issue in the roster is a fix: ${named(rows)}` };
  }
  return { bump: 'minor', why: `the roster carries more than fixes: ${named(other)}` };
}

export async function decideRosterVersion(
  projectId: string,
  roster: readonly string[],
): Promise<VersionDecision> {
  const [runs, line, bump] = await Promise.all([
    readLineageRuns(db, projectId),
    releaseLineOf(projectId),
    rosterBumpOf(db, projectId, roster),
  ]);
  return decideVersion(runs, roster, line, bump);
}

export interface StampedRelease {
  runId: string;
  version: string;
  at: Date;
  openedAt: Date;
  metadata: Record<string, unknown>;
}

export async function readStampedReleases(projectId: string): Promise<StampedRelease[]> {
  return (await releaseReadRuns(projectId))
    .flatMap((r) =>
      r.releasedAt === null
        ? []
        : [
            {
              runId: r.id,
              version: r.version,
              at: r.releasedAt,
              openedAt: r.startedAt,
              metadata: r.metadata,
            },
          ],
    )
    .sort(
      (a, b) =>
        a.at.getTime() - b.at.getTime() || (a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0),
    );
}

// highest version by release order, never the last stamped (a later backfill of an older one must not displace it), never a landing on a branch production does not deploy from.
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

export async function currentReleaseVersion(projectId: string): Promise<string | null> {
  const read = await readReleasePath(projectId);
  const production = read.ok ? read.path.production : null;
  const deploysFrom = production?.declaration.deploysFrom ?? null;
  const delivers = read.ok && landingDelivers(await approvalRequired(projectId), deploysFrom);
  if (!production && !delivers) return null;
  const stamped = await readStampedReleases(projectId);
  return servingRelease(stamped, deploysFrom, delivers)?.version ?? null;
}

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

function chainOf(runs: readonly LineageRun[], run: LineageRun): LineageRun[] {
  const { headOf, attemptsOf } = lineageOf(runs);
  return attemptsOf.get(headOf.get(run.id)?.id ?? run.id) ?? [run];
}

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
  // a prerelease line declared below what this project already claimed would hand out a lower version after a higher one; the line is the operator's to raise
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
  issueIds: readonly string[];
  given?: string | null;
  bump?: ReleaseBump | null;
}

const GIVEN_CHOICE: ReleaseVersionChoice = { step: 'given', why: 'the cut named this version' };

export async function cutReleaseVersion(tx: Tx, args: CutReleaseVersionArgs): Promise<string> {
  return (await cutReleaseVersionChosen(tx, args)).version;
}

export async function cutReleaseVersionChosen(
  tx: Tx,
  args: CutReleaseVersionArgs,
): Promise<{ version: string; chose: ReleaseVersionChoice }> {
  const { runId, projectId, issueIds } = args;
  await lockProjectVersions(tx, projectId);

  const [runs, line, bump] = await Promise.all([
    readLineageRuns(tx, projectId, runId),
    releaseLineOf(projectId),
    rosterBumpOf(tx, projectId, issueIds, args.bump ?? null),
  ]);
  const decision = decideVersion(runs, issueIds, line, bump);
  const given = args.given ?? null;
  if (given !== null && !(decision.kind === 'reused' && decision.version === given)) {
    await refuseUnwearable(tx, { runId, projectId, version: given, at: 'cut', runs });
    const pred = predecessorOf(runs, issueIds, null, null);
    const version = await wearGiven(tx, {
      runId,
      projectId,
      version: given,
      recutOf: pred,
      attempt: pred ? chainOf(runs, pred).length + 1 : 1,
    });
    return { version, chose: GIVEN_CHOICE };
  }
  if (decision.kind !== 'first' && decision.kind !== 'reused' && decision.kind !== 'bumped') {
    refuseDecision(projectId, decision, runs);
  }
  const { version } = decision;
  if (!(await stampReleaseVersion(runId, version, tx))) throw versionConflict(projectId, version);
  await writeRunMetadata(runId, { merge: { versionCut: cutRecordOf(decision) }, touch: false }, tx);
  return { version, chose: decision.chose };
}

export function givenReleaseVersion(text: string): string | null {
  const parsed = parseReleaseVersion(text.trim().replace(/^v/i, ''));
  return parsed && isStorableReleaseVersion(parsed) ? formatReleaseVersion(parsed) : null;
}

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

// a record is not held to the standing-above-highest check: it names what shipped, which may be older than what was claimed since
async function refuseUnwearable(
  tx: Tx,
  args: {
    runId: string;
    projectId: string;
    version: string;
    at: 'record' | 'cut';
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

async function wearGiven(
  tx: Tx,
  args: {
    runId: string;
    projectId: string;
    version: string;
    recutOf: LineageRun | null;
    attempt: number;
  },
): Promise<string> {
  const { runId, projectId, version, recutOf } = args;
  if (!(await stampReleaseVersion(runId, version, tx))) throw versionConflict(projectId, version);
  const given: VersionCutRecord = {
    decided: 'given',
    chose: GIVEN_CHOICE,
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

export async function takeGivenVersion(
  tx: Tx,
  args: { runId: string; projectId: string; version: string },
): Promise<string> {
  const { runId, projectId, version } = args;
  await lockProjectVersions(tx, projectId);
  await refuseUnwearable(tx, { runId, projectId, version, at: 'record' });
  return wearGiven(tx, { runId, projectId, version, recutOf: null, attempt: 1 });
}
