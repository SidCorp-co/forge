import { contentLanguageName, releaseNoteAttention } from '@forge/contracts/content-language';
import { releaseNoteUnwritten, sentencesIn } from '@forge/contracts/release-notes';
import type { ReleaseRangeUnchecked } from '@forge/contracts/release-page';
import type {
  ReleaseEndedRunHold,
  ReleasePendingApproval,
  ReleaseVersionCarrier,
} from '@forge/contracts/releases';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsOf, uuidArray } from '../db/raw-sql.js';
import { rowsPerProject } from '../db/read-memo.js';
import { type IssueStatus, issues, jobs, pipelineRuns, schedules } from '../db/schema.js';
import {
  activeIssuePrefix,
  designOnlyMarkSql,
  waitingAtSql,
  waitingForReleaseSql,
} from '../issues/index.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { readReleasePath } from '../project-config/index.js';
import { nextRunFor } from '../schedules/index.js';
import { releaseRunnerLabelOf, resolveReleaseChannels } from './channel.js';
import { readEndedRunHolds } from './ended-claims.js';
import { RELEASE_GATE_STATUS, resolveReleaseGate } from './gate.js';
import { pendingApprovalOfRun } from './pending-approval.js';
import { releaseBranches } from './plan.js';
import { uncheckedOf } from './range-outside.js';
import { endedAccount, type ReleaseRunEnded } from './run-ended.js';
import { carriersIn, carriersOf } from './version-rule.js';
import { currentReleaseVersion } from './version-store.js';

export { approvalAskedSql, runClaimsOf, waitingIssueIds } from './waiting-issues.js';

export interface ReleaseRosterEntry {
  id: string;
  displayId: string;
  title: string;
  mergedAt: string | null;
  waitingDays: number | null;
  claimedByRunId: string | null;
}

export interface ReleaseRoster {
  gateStatus: IssueStatus | null;
  channels: string[];
  releaseRunnerLabel: string | null;
  baseBranch: string | null;
  nextCutAt: string | null;
  // read off the ship stamp, not the run status: `cancelConcludedRun` flips a `completed` run to `cancelled` without taking the bytes down
  currentVersion: string | null;
  issues: ReleaseRosterEntry[];
}

async function nextScheduledCutAt(projectId: string): Promise<string | null> {
  const rows = await db
    .select({ cron: schedules.cron })
    .from(schedules)
    .where(
      and(
        eq(schedules.projectId, projectId),
        eq(schedules.kind, 'release_batch'),
        eq(schedules.enabled, true),
      ),
    );
  const times = rows
    .map((r) => nextRunFor(r.cron))
    .filter((d): d is Date => d != null)
    .sort((a, b) => a.getTime() - b.getTime());
  return times[0]?.toISOString() ?? null;
}

export async function loadReleaseRoster(projectId: string): Promise<ReleaseRoster> {
  const gateStatus = await resolveReleaseGate(projectId);
  const channels = await resolveReleaseChannels(projectId);
  if (!gateStatus) {
    return {
      gateStatus: null,
      channels: [],
      releaseRunnerLabel: null,
      baseBranch: null,
      nextCutAt: null,
      currentVersion: null,
      issues: [],
    };
  }
  const nextCutAt = await nextScheduledCutAt(projectId);
  const currentVersion = await currentReleaseVersion(projectId);
  const read = await readReleasePath(projectId);

  const rows = await db
    .select({
      id: issues.id,
      issSeq: issues.issSeq,
      title: issues.title,
      mergedAt: issues.mergedAt,
      releaseBatchRunId: issues.releaseBatchRunId,
    })
    .from(issues)
    // a design-only issue ships nothing a release carries: it closes on its approved revisions
    .where(
      and(
        eq(issues.projectId, projectId),
        waitingAtSql(sql`${issues}`, gateStatus),
        sql`NOT ${designOnlyMarkSql(sql`${issues}`)}`,
      ),
    )
    .orderBy(sql`${issues.mergedAt} ASC NULLS LAST`);

  const now = Date.now();
  const prefix = await activeIssuePrefix(projectId);
  return {
    gateStatus,
    channels: channels.map((c) => c.provider),
    releaseRunnerLabel: releaseRunnerLabelOf(channels),
    baseBranch: read.ok ? read.path.defaultBranch : null,
    nextCutAt,
    currentVersion,
    issues: rows.map((r) => ({
      id: r.id,
      displayId: r.issSeq != null ? formatIssueRef(prefix, r.issSeq) : r.id,
      title: r.title ?? '(untitled)',
      mergedAt: r.mergedAt ? r.mergedAt.toISOString() : null,
      waitingDays: r.mergedAt
        ? Math.floor((now - r.mergedAt.getTime()) / (24 * 60 * 60 * 1000))
        : null,
      claimedByRunId: r.releaseBatchRunId,
    })),
  };
}

export async function findReleaseBatchRun(
  runId: string,
): Promise<{ id: string; projectId: string; version: string | null } | null> {
  const [run] = await db
    .select({
      id: pipelineRuns.id,
      projectId: pipelineRuns.projectId,
      version: pipelineRuns.releaseVersion,
      metadata: pipelineRuns.metadata,
    })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1);
  if (!run) return null;
  const meta = (run.metadata ?? {}) as Record<string, unknown>;
  return meta.source === 'release-batch'
    ? { id: run.id, projectId: run.projectId, version: run.version }
    : null;
}

export async function isOpenReleaseBatchRun(projectId: string, runId: string): Promise<boolean> {
  const [run] = await db
    .select({
      projectId: pipelineRuns.projectId,
      kind: pipelineRuns.kind,
      status: pipelineRuns.status,
      metadata: pipelineRuns.metadata,
    })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1);
  if (!run) return false;
  const meta = (run.metadata ?? {}) as Record<string, unknown>;
  return (
    run.projectId === projectId &&
    run.kind === 'system' &&
    meta.source === 'release-batch' &&
    (run.status === 'running' || run.status === 'paused')
  );
}

export interface ActiveReleaseBatchInfo {
  runId: string;
  issueIds: string[];
  startedAt: string;
  version: string | null;
}

export async function getActiveReleaseBatch(
  projectId: string,
): Promise<ActiveReleaseBatchInfo | null> {
  // each project's newest running batch, every project a read weighs in one statement (`db/read-memo.ts:rowsPerProject`); a write reads its own
  const [run] = await rowsPerProject(
    'activeReleaseBatch',
    projectId,
    async (ids) =>
      rowsOf<{
        id: string;
        project_id: string;
        metadata: unknown;
        started_at: Date;
        release_version: string | null;
      }>(
        await db.execute(sql`
          SELECT DISTINCT ON (r.project_id) r.id, r.project_id::text AS project_id, r.metadata,
                 r.started_at, r.release_version
            FROM pipeline_runs r
           WHERE r.project_id = ANY(${uuidArray(ids)})
             AND r.kind = 'system'
             AND r.status IN ('running', 'paused')
             AND (r.metadata->>'source') = 'release-batch'
           ORDER BY r.project_id, r.started_at DESC`),
      ),
    (r) => r.project_id,
  );
  if (!run) return null;

  const claimedIssues = await db
    .select({ id: issues.id })
    .from(issues)
    .where(eq(issues.releaseBatchRunId, run.id));

  return {
    runId: run.id,
    issueIds: claimedIssues.map((r) => r.id),
    startedAt:
      run.started_at instanceof Date ? run.started_at.toISOString() : String(run.started_at),
    version: run.release_version,
  };
}

interface ReleaseBatchIssue {
  id: string;
  displayId: string;
  title: string;
  releaseNotes: unknown;
  status: IssueStatus;
}

// null for a run opened before the verdict was recorded: `preferenceMet: false` there would claim a reading nobody took
interface ReleaseRunnerAccount {
  label: string | null;
  preferenceMet: boolean;
  claimedByDeviceId: string | null;
}

interface ReleaseBatchContext {
  runId: string;
  projectId: string;
  gateStatus: IssueStatus | null;
  ended: ReleaseRunEnded | null;
  version: string | null;
  defaultBranch: string | null;
  deploysFrom: string | null;
  releasePathUnreadable: string | null;
  deployPlanned: boolean;
  promotePlanned: boolean;
  releaseRunner: ReleaseRunnerAccount | null;
  pendingApproval: ReleasePendingApproval | null;
  carried: { carriers: ReleaseVersionCarrier[]; by: string | null; at: string | null } | null;
  // a failed or aborted unshipped run whose box took its job and left unsaid what left it: the next cut of its roster is refused `RELEASE_VERSION_UNDECIDED` until `POST …/carried` says it
  carriedOwed: boolean;
  issues: ReleaseBatchIssue[];
  endedRunHolds: ReleaseEndedRunHold[];
  rangeUnchecked: ReleaseRangeUnchecked[] | null;
}

async function carriedAccount(
  runId: string,
  meta: Record<string, unknown>,
  ended: boolean,
): Promise<Pick<ReleaseBatchContext, 'carried' | 'carriedOwed'>> {
  const said = meta.carried as { carriers?: unknown; by?: unknown; at?: unknown } | undefined;
  const carried =
    said && typeof said === 'object'
      ? {
          carriers: carriersIn(said.carriers),
          by: typeof said.by === 'string' ? said.by : null,
          at: typeof said.at === 'string' ? said.at : null,
        }
      : null;
  if (!ended) return { carried, carriedOwed: false };
  const [taken] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.pipelineRunId, runId),
        sql`(${jobs.dispatchedAt} IS NOT NULL OR ${jobs.heldBy} IS NOT NULL)`,
      ),
    )
    .limit(1);
  const reading = carriersOf({ metadata: meta, reachedBox: taken !== undefined });
  return { carried, carriedOwed: reading.kind === 'unknown' };
}

async function releaseRunnerAccount(
  runId: string,
  meta: Record<string, unknown>,
): Promise<ReleaseRunnerAccount | null> {
  const recorded = meta.releaseRunner;
  if (typeof recorded !== 'object' || recorded === null) return null;
  const { label, preferenceMet } = recorded as { label?: unknown; preferenceMet?: unknown };
  const [job] = await db
    .select({ deviceId: jobs.deviceId })
    .from(jobs)
    .where(and(eq(jobs.pipelineRunId, runId), eq(jobs.type, 'release_batch')))
    .orderBy(sql`${jobs.queuedAt} DESC`)
    .limit(1);
  return {
    label: typeof label === 'string' && label.length > 0 ? label : null,
    preferenceMet: preferenceMet === true,
    claimedByDeviceId: job?.deviceId ?? null,
  };
}

export async function loadReleaseBatchContext(runId: string): Promise<ReleaseBatchContext | null> {
  const [run] = await db
    .select({
      id: pipelineRuns.id,
      projectId: pipelineRuns.projectId,
      metadata: pipelineRuns.metadata,
      releaseVersion: pipelineRuns.releaseVersion,
      status: pipelineRuns.status,
      releasedAt: pipelineRuns.releaseReleasedAt,
      finishedAt: pipelineRuns.finishedAt,
    })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1);

  if (!run) return null;
  const meta = (run.metadata ?? {}) as Record<string, unknown>;
  if (meta.source !== 'release-batch') return null;

  const { ended, issuesWhere } = endedAccount(runId, { ...run, metadata: meta });
  const gateStatus = (meta.gateStatus as IssueStatus | undefined) ?? RELEASE_GATE_STATUS;
  const deployPlanned = (meta.deployPlanned as boolean | undefined) ?? false;
  const promotePlanned = (meta.promotePlanned as boolean | undefined) ?? false;

  const read = await readReleasePath(run.projectId);
  const branches = read.ok
    ? releaseBranches(read.path)
    : { defaultBranch: null, deploysFrom: null, promotePlanned: false };

  const claimedIssues = await db
    .select({
      id: issues.id,
      issSeq: issues.issSeq,
      title: issues.title,
      releaseNotes: issues.releaseNotes,
      status: issues.status,
    })
    .from(issues)
    .where(issuesWhere);

  const claimedPrefix = await activeIssuePrefix(run.projectId);
  return {
    runId,
    projectId: run.projectId,
    gateStatus: ended ? null : gateStatus,
    ended,
    version: run.releaseVersion,
    defaultBranch: branches.defaultBranch,
    deploysFrom: branches.deploysFrom,
    releasePathUnreadable: read.ok ? null : read.reason,
    deployPlanned,
    promotePlanned,
    releaseRunner: await releaseRunnerAccount(runId, meta),
    pendingApproval: await pendingApprovalOfRun(run.projectId, runId),
    // an ended, unshipped run: what the version rule reads off it before the next cut
    ...(await carriedAccount(
      runId,
      meta,
      run.releasedAt === null && (run.status === 'failed' || run.status === 'cancelled'),
    )),
    issues: claimedIssues.map((r) => ({
      id: r.id,
      displayId: r.issSeq != null ? formatIssueRef(claimedPrefix, r.issSeq) : r.id,
      title: r.title ?? '(untitled)',
      releaseNotes: r.releaseNotes,
      status: r.status,
    })),
    endedRunHolds: (await readEndedRunHolds(run.projectId, gateStatus)).filter(
      (h) => h.runId !== runId,
    ),
    rangeUnchecked: uncheckedOf((meta.range as { unchecked?: unknown } | undefined)?.unchecked),
  };
}

export async function owedReleaseNotes(
  projectId: string,
): Promise<{ issueId: string; key: string }[]> {
  const [rows, prefix] = await Promise.all([
    db
      .select({ id: issues.id, seq: issues.issSeq })
      .from(issues)
      .where(
        and(
          eq(issues.projectId, projectId),
          waitingForReleaseSql(sql`${issues}`),
          isNull(issues.releaseBatchRunId),
          sql`(${issues.releaseNotes} IS NULL OR ${issues.releaseNotes} = 'null'::jsonb)`,
        ),
      )
      .orderBy(sql`${issues.mergedAt} ASC NULLS LAST`, asc(issues.id)),
    activeIssuePrefix(projectId),
  ]);
  return rows.map((r) => ({ issueId: r.id, key: formatIssueRef(prefix, r.seq) }));
}

const ENDED_RUN_STATUSES = ['completed', 'failed', 'cancelled'];

export async function warnedReleaseNotes(
  projectId: string,
  language: string,
): Promise<{ issueId: string; key: string; release: string | null; problems: string[] }[]> {
  const [rows, prefix] = await Promise.all([
    db
      .select({
        id: issues.id,
        seq: issues.issSeq,
        notes: issues.releaseNotes,
        release: pipelineRuns.releaseVersion,
        runStatus: pipelineRuns.status,
        shippedAt: pipelineRuns.releaseReleasedAt,
      })
      .from(issues)
      .leftJoin(pipelineRuns, eq(pipelineRuns.id, issues.releaseBatchRunId))
      .where(
        and(
          eq(issues.projectId, projectId),
          waitingForReleaseSql(sql`${issues}`),
          sql`${issues.releaseNotes} IS NOT NULL AND ${issues.releaseNotes} <> 'null'::jsonb`,
        ),
      )
      .orderBy(sql`${issues.mergedAt} ASC NULLS LAST`, asc(issues.id)),
    activeIssuePrefix(projectId),
  ]);
  return rows.flatMap((r) => {
    if (!r.notes || r.notes.section === 'Skip') return [];
    // a release that ended (shipped, or its run concluded) reads its notes as it ended with them; only one still to ship is fixed
    if (r.shippedAt !== null || (r.runStatus !== null && ENDED_RUN_STATUSES.includes(r.runStatus)))
      return [];
    const found = releaseNoteAttention(language, r.notes.userFacing);
    const owed = releaseNoteUnwritten(r.notes);
    const problems = [
      ...(owed === 'untitled' ? ['note needs a short title'] : []),
      ...(owed === 'not_one_sentence'
        ? [`note needs one sentence (it says ${sentencesIn(r.notes.userFacing)})`]
        : []),
      ...(found.notInLanguage ? [`not in ${contentLanguageName(language)}`] : []),
      ...found.references,
    ];
    return problems.length > 0
      ? [
          {
            issueId: r.id,
            key: formatIssueRef(prefix, r.seq),
            release: r.runStatus === null ? null : r.release,
            problems,
          },
        ]
      : [];
  });
}

export async function releaseVersionsAmong(
  projectId: string,
  versions: readonly string[],
): Promise<Set<string>> {
  if (versions.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ version: pipelineRuns.releaseVersion })
    .from(pipelineRuns)
    .where(
      and(
        eq(pipelineRuns.projectId, projectId),
        inArray(pipelineRuns.releaseVersion, [...new Set(versions)]),
      ),
    );
  return new Set(rows.map((r) => r.version).filter((v): v is string => v !== null));
}
