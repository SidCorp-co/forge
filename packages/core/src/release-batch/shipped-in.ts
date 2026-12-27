// A version closes the issue into the release holding its landing; `none` says no shipped release holds it, so the next release takes it.
// Only what Forge's rows contradict is refused: a release that never shipped, or one cut before the issue landed.

import { and, eq, inArray, sql } from 'drizzle-orm';
import { postIssueNotice } from '../comments/index.js';
import { db } from '../db/client.js';
import { rowsOf, uuidArray } from '../db/raw-sql.js';
import { memoizedPerId, rowsPerProject } from '../db/read-memo.js';
import { type IssueStatus, issues, pipelineRuns } from '../db/schema.js';
import { resolveSourceHost } from '../integrations/source-host/index.js';
import {
  accountActor,
  CLAIMABLE_COMMIT,
  claimIssuesForRelease,
  currentTrailRecordSql,
  draftMissingReleaseNotes,
  filingAnsweredBy,
  heldByEndedRelease,
  issueDisplayIds,
  type MarkedCommit,
  recordActivityTx,
  returnTakenClaims,
  type TransitionActor,
  waitingForReleaseSql,
  waitingRows,
} from '../issues/index.js';
import { emitEvent } from '../outbox/index.js';
import { readGateProfile } from '../project-config/index.js';
import { blocker } from './blocker-kit.js';
import type { ReleaseBlocker } from './blocker-sentences.js';
import { shippedIntoCloseReason } from './close-reason.js';
import { closeRoster } from './close-roster.js';
import { RELEASE_GATE_STATUS } from './gate.js';
import { moveClaimedToGate } from './gate-move.js';
import { clearReleaseHolds, RELEASE_SHIPPED_IN_OWED, type ReleaseHold } from './hold.js';
import { refuseRelease } from './refuse.js';
import { releaseClaims } from './releasing-recovery.js';
import { refuseNotHeld } from './shipped-in-held.js';
import { shippedReleaseRuns } from './shipped-releases.js';
import { type ShippedVersion, shippedVersions } from './shipped-versions.js';
import { issueIdsOf } from './versions.js';

export const SHIPPED_IN_NONE = 'issue.shippedInNone';

export interface OwedRelease {
  runId: string;
  version: string;
  commit: string | null;
  cutAt: Date;
  issueIds: readonly string[];
}

export type ShippedInOwed = ReadonlyMap<
  string,
  { releases: readonly OwedRelease[]; commit: MarkedCommit | null }
>;

async function owedReleases(projectId: string): Promise<OwedRelease[]> {
  const [batch, shipped] = await Promise.all([
    shippedReleaseRuns(projectId),
    shippedVersions(projectId),
  ]);
  const cut = new Set(batch.map((r) => r.runId));
  const recorded = shipped.filter((v) => !cut.has(v.runId));
  if (recorded.length === 0) return batch;
  const rosterOf = await memoizedPerId(
    'owedReleaseRosters',
    recorded.map((r) => r.runId),
    async (ids) => {
      const rows = await db
        .select({ id: pipelineRuns.id, roster: pipelineRuns.releaseRoster })
        .from(pipelineRuns)
        .where(inArray(pipelineRuns.id, [...ids]));
      return new Map(
        rows.map((r) => [r.id, issueIdsOf((r.roster ?? {}) as Record<string, unknown>)]),
      );
    },
  );
  return [...batch, ...recorded.map((v) => ({ ...v, issueIds: rosterOf.get(v.runId) ?? [] }))].sort(
    (a, b) => a.cutAt.getTime() - b.cutAt.getTime(),
  );
}

export async function shippedInOwed(
  projectId: string,
  issueIds: readonly string[],
): Promise<ShippedInOwed> {
  if (issueIds.length === 0) return new Map();
  return heldBy(projectId, issueIds, await owedReleases(projectId), { markedAfterCut: true });
}

interface CutRelease {
  cutAt: Date;
  issueIds: readonly string[];
}

interface LandedRow {
  id: string;
  project_id: string;
  landed_at: Date | string;
  observed: string | null;
  mark_at: Date | string | null;
  marked: boolean | null;
  claim: string | null;
  none_at: Date | string | null;
}

interface Landed {
  id: string;
  landedAt: Date;
  markedAt: Date | null;
  noneAt: Date | null;
  commit: MarkedCommit | null;
}

const landedWaitingRead = async (projectIds: readonly string[]): Promise<LandedRow[]> => {
  const waiting = await Promise.all(projectIds.map((id) => waitingRows(id)));
  const ids = waiting.flat().flatMap((r) => (r.landed && !r.claimed ? [r.id] : []));
  if (ids.length === 0) return [];
  return rowsOf<LandedRow>(
    await db.execute(sql`
      SELECT i.id::text AS id, i.project_id::text AS project_id, i.merged_at AS landed_at,
             lower(nullif(i.merged_commit_sha, '')) AS observed,
             m.at AS mark_at, m.marked, m.claim,
             (SELECT max(a.created_at) FROM activity_log a
               WHERE a.issue_id = i.id AND a.action = ${SHIPPED_IN_NONE}) AS none_at
        FROM issues i
        LEFT JOIN ${currentTrailRecordSql(sql`i`)} m ON true
       WHERE i.id = ANY(${uuidArray(ids)})
       ORDER BY i.merged_at, i.id`),
  );
};

function landedOf(r: LandedRow): Landed {
  const claim = r.marked ? (r.claim?.toLowerCase() ?? null) : null;
  return {
    id: r.id.toLowerCase(),
    landedAt: new Date(r.landed_at),
    markedAt: r.marked && r.mark_at ? new Date(r.mark_at) : null,
    noneAt: r.none_at ? new Date(r.none_at) : null,
    commit: r.observed
      ? { sha: r.observed, provenance: 'observed' }
      : claim && CLAIMABLE_COMMIT.test(claim)
        ? { sha: claim, provenance: 'asserted' }
        : null,
  };
}

export async function heldBy<R extends CutRelease>(
  projectId: string,
  issueIds: readonly string[],
  releases: readonly R[],
  opts: { markedAfterCut: boolean },
): Promise<Map<string, { releases: readonly R[]; commit: MarkedCommit | null }>> {
  const out = new Map<string, { releases: readonly R[]; commit: MarkedCommit | null }>();
  if (issueIds.length === 0 || releases.length === 0) return out;
  const asked = new Set(issueIds.map((id) => id.toLowerCase()));
  const rows = await rowsPerProject(
    'shippedInLanded',
    projectId,
    landedWaitingRead,
    (r) => r.project_id,
  );
  for (const row of rows.map(landedOf)) {
    if (!asked.has(row.id) || !row.markedAt) continue;
    const markedAt = row.markedAt;
    if (row.noneAt && row.noneAt >= markedAt) continue;
    const holding = releases.filter(
      (r) =>
        r.cutAt >= row.landedAt &&
        (!opts.markedAfterCut || r.cutAt < markedAt) &&
        !r.issueIds.includes(row.id),
    );
    if (holding.length > 0) out.set(row.id, { releases: holding, commit: row.commit });
  }
  return out;
}

export async function shippedInBlocker(
  projectId: string,
  issueIds: readonly string[],
): Promise<ReleaseBlocker | null> {
  const owed = await shippedInOwed(projectId, issueIds);
  if (owed.size === 0) return null;
  const ids = [...owed.keys()];
  const versions = [
    ...new Set([...owed.values()].flatMap((o) => o.releases.map((r) => r.version))),
  ];
  const shown = await issueDisplayIds(ids);
  return blocker('RELEASE_SHIPPED_IN_OWED', {
    issueIds: ids,
    displayIds: ids.map((id) => shown.get(id) ?? id),
    versions,
  });
}

interface NamedRelease {
  version: string;
  commit: string | null;
}

function checkClause(releases: readonly NamedRelease[], commit: MarkedCommit | null): string {
  const named = releases
    .map((r) =>
      r.commit
        ? `${r.version} at \`${r.commit}\``
        : `${r.version} (recorded naming no commit: read its tag v${r.version})`,
    )
    .join(', ');
  return commit
    ? `whether its landing \`${commit.sha}\` (${commit.provenance}) is in ${named}`
    : `which release holds its landing (${named} may)`;
}

export const RECORD_IT =
  'record it: POST /api/projects/:id/shipped-in-records { issueId, version, evidence }, with ' +
  '`version: null` where none holds it.';

export function shippedInHold(owed: {
  releases: readonly NamedRelease[];
  commit: MarkedCommit | null;
  refused?: string | undefined;
}): ReleaseHold {
  const versions = owed.releases.map((r) => r.version).join(', ');
  const refused = owed.refused
    ? ` Release ${versions} finished and could not record it as shipped there: ${owed.refused}.`
    : '';
  return {
    code: RELEASE_SHIPPED_IN_OWED,
    reason:
      `This issue landed before release ${versions} was cut and was marked merged only after, so ` +
      `that release never claimed it and no later release finds its work new.${refused} Check with ` +
      `git ${checkClause(owed.releases, owed.commit)}, and ${RECORD_IT}`,
    owes: 'agent',
    waitingFor: `the issue's agent to record which release shipped it (${versions})`,
  };
}

// whether it shipped is the agent's to read with git, so the hold is the agent's whatever blocker the abort named
export function abortShippedInHold(args: {
  version: string | null;
  reason: string;
  releases: readonly NamedRelease[];
  commit: MarkedCommit | null;
  refused?: string | undefined;
}): ReleaseHold {
  const release = args.version ? `Release ${args.version}` : 'The release';
  const versions = args.releases.map((r) => r.version).join(', ');
  const refused = args.refused ? ` Its record there was refused: ${args.refused}.` : '';
  return {
    code: RELEASE_SHIPPED_IN_OWED,
    reason:
      `${release} was aborted by its release run: ${args.reason} This issue landed before release ` +
      `${versions} was cut, which did not carry it, so its work may already have shipped there, and ` +
      `no automatic release cuts it again while this stands.${refused} Check with git ` +
      `${checkClause(args.releases, args.commit)}, and ${RECORD_IT}`,
    owes: 'agent',
    waitingFor: `the issue's agent to record which release shipped it (${versions})`,
  };
}

interface ShippedInArgs {
  projectId: string;
  issueId: string;
  version: string | null;
  evidence: string;
  userId: string;
}

export type ShippedInResult =
  | { issueId: string; version: string; runId: string; closed: true }
  | { issueId: string; version: null; closed: false };

interface ShippedInRow {
  id: string;
  status: IssueStatus;
  reopenCount: number;
  issSeq: number;
  landedAt: Date | null;
  claimedBy: string | null;
  endedClaim: boolean;
  waiting: boolean;
}

export async function readShippedInRow(
  projectId: string,
  issueId: string,
): Promise<ShippedInRow | undefined> {
  const [row] = await db
    .select({
      id: issues.id,
      status: issues.status,
      reopenCount: issues.reopenCount,
      issSeq: issues.issSeq,
      landedAt: issues.mergedAt,
      claimedBy: issues.releaseBatchRunId,
      // a release that ended without shipping still claims it: a row its person may record
      endedClaim: sql<boolean>`${heldByEndedRelease(sql`${issues.releaseBatchRunId}`)}`,
      waiting: sql<boolean>`${waitingForReleaseSql(sql`${issues}`)}`,
    })
    .from(issues)
    .where(and(eq(issues.projectId, projectId), eq(issues.id, issueId)))
    .limit(1);
  return row;
}

export interface ShippingRelease {
  runId: string;
  version: string;
  cutAt: Date;
  commit: string | null;
}

export function refuseCutBeforeLanding(
  issSeq: number,
  landedAt: Date,
  release: ShippingRelease,
): void {
  if (release.cutAt >= landedAt) return;
  throw refuseRelease(
    'RELEASE_SHIPPED_IN_BEFORE_LANDING',
    `Release ${release.version} was cut at ${release.cutAt.toISOString()}, before ISS-${issSeq} landed at ${landedAt.toISOString()}, so it cannot hold that landing. Name the release cut after it, or \`version: null\`. Where that is the time the mark was recorded and the commit landed earlier, date the mark at the landing: unmark and mark again with \`landedAt\`, or on a closed issue POST /api/issues/:id/merge/correction with \`landedAt\` (ISS-1226).`,
    '/version',
  );
}

export async function shipInto(args: {
  projectId: string;
  row: ShippedInRow;
  release: ShippingRelease;
  actor: TransitionActor;
  authorId: string;
  notice: string;
  /** The close's own short reason naming the release; the notice carries the record. */
  reason: string;
}): Promise<void> {
  const { row, release } = args;
  const took = await claimIssuesForRelease({
    projectId: args.projectId,
    issueIds: [row.id],
    gateStatus: row.status,
    runId: release.runId,
    fromEndedRelease: true,
  });
  if (took.length === 0) {
    throw refuseRelease(
      'RELEASE_SHIPPED_IN_NOT_WAITING',
      `ISS-${row.issSeq} was claimed by another writer while this record was made; read it again.`,
      '/issueId',
    );
  }
  try {
    // a landed row the record takes is the release's to move first (REQ-137 BC-2)
    if ((await readGateProfile(args.projectId)) !== 'strict')
      await draftMissingReleaseNotes(args.projectId, [row.id]);
    const [moved] = await moveClaimedToGate(
      [{ id: row.id, status: row.status }],
      release.runId,
      args.authorId,
    );
    const status = (moved?.status ?? row.status) as IssueStatus;
    const outcome = await closeRoster(
      [{ id: row.id, status, reopenCount: row.reopenCount, projectId: args.projectId }],
      release.runId,
      args.actor,
      undefined,
      args.reason,
    );
    const failed = outcome.failed[0];
    if (failed) {
      throw refuseRelease(
        'RELEASE_SHIPPED_IN_CLOSE_REFUSED',
        `ISS-${row.issSeq} waits for a release, but its close into ${release.version} was refused${failed.code ? ` (${failed.code})` : ''}: ${failed.reason} Nothing was recorded and the issue stays at the gate; settle what the refusal names, then record it again.`,
        '/issueId',
      );
    }
  } finally {
    // the claim was a lock for this write only; a row taken from an ended release that did not close goes back to it, held as before
    const fromEnded = took.flatMap((c) => (c.heldBy ? [{ id: c.id, heldBy: c.heldBy }] : []));
    await db.transaction(async (tx) => {
      await returnTakenClaims(tx, release.runId, fromEnded);
      await releaseClaims(tx, release.runId, [row.id]);
    });
  }
  await postIssueNotice({ issueId: row.id, authorId: args.authorId, body: args.notice });
  await emitEvent(db, 'release.shipped', {
    projectId: args.projectId,
    runId: release.runId,
    version: release.version,
    issueIds: [row.id],
  });
  await clearReleaseHolds([row.id]);
}

export async function recordShippedIn(args: ShippedInArgs): Promise<ShippedInResult> {
  const row = await readShippedInRow(args.projectId, args.issueId);
  const live = row?.claimedBy != null && !row.endedClaim;
  // a draft filed for a merge its project owed a filing for closes on the release that shipped that merge, from `draft`: its code landed before it was filed
  const filing =
    row && row.status === 'draft' && !live && row.landedAt ? await filingAnsweredBy(row.id) : null;
  const waiting = row?.waiting === true || filing !== null;
  if (!row || !waiting || live || !row.landedAt) {
    throw refuseRelease(
      'RELEASE_SHIPPED_IN_NOT_WAITING',
      !row
        ? `No issue ${args.issueId} is on this project.`
        : live
          ? `ISS-${row.issSeq} is claimed by release run ${row.claimedBy}, still at work; that release closes it, not a shipped-in record.`
          : !row.landedAt
            ? `ISS-${row.issSeq} holds no merged mark, so there is no landing a release could have shipped: mark it merged first.`
            : row.status === 'draft'
              ? `ISS-${row.issSeq} is \`draft\`, and its landing is no merge this project owed a filing for: only such a draft, marked merged at that merge's commit and answering it alone, is recorded on the release that shipped it from \`draft\`.`
              : row.status === 'closed'
                ? `ISS-${row.issSeq} is \`closed\` and waits for no release: a shipped release already holds its work, or it closed with nothing a release carries. Where a shipped-in record named the wrong release, correct it with the same call carrying \`corrects: "<the version it names now>"\` and a \`reason\`.`
                : `ISS-${row.issSeq} is \`${row.status}\`; only an issue waiting for a release (at \`${RELEASE_GATE_STATUS}\`, or closed met in scope with no release holding it), or a draft filed for a merge its project owed a filing for, can be recorded as shipped by an earlier release.`,
      '/issueId',
    );
  }
  if (filing && args.version === null) {
    throw refuseRelease(
      'RELEASE_SHIPPED_IN_NOT_WAITING',
      `ISS-${row.issSeq} is a draft filed for change request ${filing.number}, which landed at ${filing.commit}: no release cut carries a draft, so it is recorded only on a release that shipped that merge. Record it once one has, naming that release's version.`,
      '/version',
    );
  }
  if (args.version === null) {
    await recordActivityTx(db, {
      issueId: row.id,
      actor: { type: 'user', id: args.userId, agency: 'agent' },
      action: SHIPPED_IN_NONE,
      payload: { evidence: args.evidence },
    });
    await clearReleaseHolds([row.id]);
    return { issueId: row.id, version: null, closed: false };
  }
  const release = await shippableRelease(
    args.projectId,
    { issSeq: row.issSeq, landedAt: row.landedAt },
    args.version,
    filing,
  );
  await refuseNotHeld(row, release);
  await shipInto({
    projectId: args.projectId,
    row,
    release,
    actor: await accountActor(args.userId),
    authorId: args.userId,
    reason: shippedIntoCloseReason(release.version),
    notice: filing
      ? `Shipped in ${release.version}, recorded by its agent: ${args.evidence}. ` +
        `This issue was filed for change request ${filing.number} after that merge landed at \`${filing.commit}\`, ` +
        `and ${release.version}'s commit \`${release.commit}\` contains it, as the repository answered; ` +
        `it is closed into ${release.version} from \`draft\`.`
      : `Shipped in ${release.version}, recorded by its agent: ${args.evidence}. ` +
        `That release was cut before this issue's merged mark was written, so it never claimed it; ` +
        `it is closed into ${release.version}${release.commit ? `, which was verified serving \`${release.commit}\`` : ', as its release record names it'}.`,
  });
  return { issueId: row.id, version: release.version, runId: release.runId, closed: true };
}

export async function shippableRelease(
  projectId: string,
  row: { issSeq: number; landedAt: Date },
  version: string,
  filing: { number: number; commit: string } | null,
): Promise<ShippedVersion> {
  // the read the release page uses, so what it reads shipped is never refused here as unknown (ISS-2179)
  const [release] = await shippedVersions(projectId, version);
  if (!release) {
    const shipped = (await shippedVersions(projectId))
      .slice(-5)
      .map((r) => r.version)
      .join(', ');
    throw refuseRelease(
      'RELEASE_SHIPPED_IN_UNKNOWN',
      `No release ${version} shipped on this project${shipped ? `; the newest that did are ${shipped}` : ''}. Name a shipped release, or send \`version: null\` where none holds the landing.`,
      '/version',
    );
  }
  refuseCutBeforeLanding(row.issSeq, row.landedAt, release);
  if (filing) await refuseUncontained(projectId, filing, release);
  return release;
}

// nothing in Forge's rows says which release holds a merge filed after it shipped, so the release's commit must contain the merge
async function refuseUncontained(
  projectId: string,
  filing: { number: number; commit: string },
  release: ShippedVersion,
): Promise<void> {
  if (release.commit === null) {
    throw refuseRelease(
      'RELEASE_SHIPPED_IN_UNVERIFIED',
      `${release.version} names no commit (its record was written without one), so whether it contains \`${filing.commit}\`, the merge of change request ${filing.number}, cannot be read. Record it on a release that names its commit.`,
      '/version',
    );
  }
  let status: string;
  try {
    const host = await resolveSourceHost(projectId, 'kernel');
    status = await host.compare(filing.commit, release.commit);
  } catch (err) {
    throw refuseRelease(
      'RELEASE_SHIPPED_IN_UNVERIFIED',
      `Whether ${release.version}'s commit \`${release.commit}\` contains \`${filing.commit}\` could not be read from this project's repository, so it is not recorded unchecked: ${err instanceof Error ? err.message : String(err)}. Record it again once the repository answers.`,
      '/version',
    );
  }
  if (status === 'ahead' || status === 'identical') return;
  throw refuseRelease(
    'RELEASE_SHIPPED_IN_NOT_CONTAINED',
    `${release.version}'s commit \`${release.commit}\` does not contain \`${filing.commit}\`, the merge of change request ${filing.number} this issue was filed for (the repository answers \`${status}\`), so that release did not ship it. Name a shipped release whose commit contains it.`,
    '/version',
  );
}
