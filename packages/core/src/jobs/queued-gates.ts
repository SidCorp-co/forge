import { HOLD_PAYLOAD_KEY } from '@forge/contracts/jobs';
import { type SQL, sql } from 'drizzle-orm';
import { deviceReach, fenceReaches } from '../credentials/token-fence.js';
import { db } from '../db/client.js';
import { gateEnforcedSql } from '../db/gate-sql.js';
import { actsAsTheBoxSql } from '../db/job-credential-sql.js';
import { memoizedPerProject } from '../db/read-memo.js';
import { contractWaitUnsettledSql } from '../db/schema-contract-waits.js';
import { patternReviewPendingSql } from '../db/schema-issue-patterns.js';
import { dispatchLivenessMs } from '../lib/dispatch-liveness.js';
import {
  capsMeetSql,
  effectiveCapabilitiesSql,
  exclusiveSql,
  requiredOfJobSql,
} from '../lib/runner-capability.js';
import {
  claimCapableSql,
  deviceNotDisabled,
  runnerFresh,
  runnerMayTakeJob,
  runnerUnlimited,
  runnerWorkspaceReady,
} from '../runners/index.js';

type GateSkipReason =
  | 'not_found'
  | 'not_queued'
  | 'pipeline_run_not_running'
  | 'retry_cooldown'
  | 'issue_busy'
  | 'runner_too_old'
  | 'runner_stale'
  | 'capability_unmet'
  | 'release_label_missing'
  | 'contract_wait_unsettled'
  | 'pattern_review_pending'
  | 'checkout_unbound'
  | 'token_cannot_reach';

interface BarrierFragments {
  /** Shared CTE chunk: `fresh_capable_runners`.
   *  Caller prefixes with `WITH ${ctes}` (and may comma-append more CTEs). */
  ctes: SQL;
  /** Gate predicates as failing-form SQL fragments. The picker negates each
   *  in its WHERE clause (`AND NOT (${predicate})`); the asserter wraps each
   *  in a CASE WHEN to report a granular skip reason. */
  predicates: {
    issueBusySession: SQL;
    issueBusyJob: SQL;
  };
}

export function buildBarrierFragments(args: {
  projectIds: readonly string[];
  livenessSeconds: number;
}): BarrierFragments {
  const { projectIds, livenessSeconds } = args;
  const projectScope =
    projectIds.length === 0
      ? sql`false`
      : sql`r.project_id IN (${sql.join(
          projectIds.map((id) => sql`${id}`),
          sql`, `,
        )})`;

  const ctes = sql`    fresh_capable_runners AS (
      SELECT r.id,
             -- boxes. A reader that selects from this CTE without correlating gets every project's
             -- runners, which reads as "a usable box exists" for a project that has none.
             r.project_id,
             r.labels,
             ${effectiveCapabilitiesSql('r')} AS caps,
             ${exclusiveSql('r')} AS exclusive,
             ${claimCapableSql('d')} AS claim_capable,
             -- claim refuses a binding that names no checkout (POOL_CHECKOUT_UNBOUND)
             COALESCE(btrim(r.repo_path), '') <> '' AS has_checkout
      FROM runners r
      JOIN devices d ON d.id = r.device_id
      WHERE ${projectScope}
        AND ${runnerFresh('r', livenessSeconds)}
        AND ${runnerUnlimited('r')}
        AND ${runnerWorkspaceReady('r')}
        AND ${deviceNotDisabled('r')}
    )`;

  const predicates = {
    issueBusySession: sql`EXISTS (
      SELECT 1 FROM agent_sessions s
      WHERE s.status IN ('queued','running')
        AND (s.metadata->>'issueId') = j.issue_id::text
        AND (j.agent_session_id IS NULL OR s.id <> j.agent_session_id)
    )`,
    issueBusyJob: sql`EXISTS (
      SELECT 1 FROM jobs other
      WHERE other.issue_id = j.issue_id
        AND other.id <> j.id
        AND other.status IN ('dispatched','held')
    )`,
  };

  return { ctes, predicates };
}

/** No fresh box of the job's project offers what the job declares (or, declaring nothing, is not reserved). Expects `j` and `fresh_capable_runners` in scope. */
const NO_BOX_OFFERS_IT: SQL = sql`NOT EXISTS (
          SELECT 1 FROM fresh_capable_runners
          WHERE project_id = j.project_id AND claim_capable
            AND ${capsMeetSql(sql`caps`, sql`exclusive`, requiredOfJobSql('j'))}
        )`;

/**
 * The arms that say no box can take a queued job, in the order they apply: none beating, none new
 * enough, none offering what the job declares. Each correlates on the job's own project:
 * uncorrelated, a project with no box of its own reads as served the moment ANY project in the set
 * has one, which is the deadlock these arms exist to name, inverted.
 */
const BOX_ARMS: SQL = sql`
        WHEN NOT EXISTS (
          SELECT 1 FROM fresh_capable_runners WHERE project_id = j.project_id
        ) THEN 'runner_stale'
        WHEN NOT EXISTS (
          SELECT 1 FROM fresh_capable_runners WHERE project_id = j.project_id AND claim_capable
        )
          THEN 'runner_too_old'
        -- ISS-1486 — boxes are up and new enough, but none offers the platform or tooling the job
        -- declares, or every one is bound only for work that declares something and this declares
        -- nothing. The job waits for a matching box to come online, and says so.
        WHEN ${NO_BOX_OFFERS_IT} THEN 'capability_unmet'`;

/**
 * What a job held for want of a device (`all_devices_exhausted`) reads: where it declares a
 * platform or tooling that no box offers, the same `capability_unmet` a never-started job reads, so
 * a job that started and lost its box says what it waits for (ISS-1494). A hold for any other cause
 * reads nothing here.
 */
const HELD_ARM: SQL = sql`CASE
          WHEN ${requiredOfJobSql('j')} <> '{}'::jsonb AND ${NO_BOX_OFFERS_IT} THEN 'capability_unmet'
          ELSE NULL
        END`;

/**
 * The gate-precedence CASE {@link gateReasonsForQueuedJobsIn} reads; the arms run in precedence
 * order, so a job's reason is the most specific one. Expects `j`, `r` and
 * `fresh_capable_runners` in scope.
 */
function buildGateReasonCase(
  predicates: BarrierFragments['predicates'],
  reachingRunnerIds: readonly string[],
): SQL {
  const reaches =
    reachingRunnerIds.length === 0
      ? sql`false`
      : sql`id IN (${sql.join(
          reachingRunnerIds.map((id) => sql`${id}`),
          sql`, `,
        )})`;
  return sql`
      CASE
        WHEN j.status = 'held' THEN ${HELD_ARM}
        WHEN j.status <> 'queued' THEN 'not_queued'
        WHEN r.status <> 'running' THEN 'pipeline_run_not_running'
        WHEN j.retry_after_at IS NOT NULL AND j.retry_after_at > now() THEN 'retry_cooldown'
        WHEN ${predicates.issueBusySession} THEN 'issue_busy'
        WHEN ${predicates.issueBusyJob} THEN 'issue_busy'
        WHEN j.issue_id IS NOT NULL AND ${gateEnforcedSql(sql`j.project_id`, 'contract_wait')}
          AND ${contractWaitUnsettledSql(sql`j.issue_id`)}
          THEN 'contract_wait_unsettled'
        WHEN j.issue_id IS NOT NULL AND ${gateEnforcedSql(sql`j.project_id`, 'patterns')}
          AND ${patternReviewPendingSql(sql`j.issue_id`)}
          THEN 'pattern_review_pending'
        ${BOX_ARMS}
        -- every box that could take it is bound to the project with no checkout, so each claim is
        -- refused POOL_CHECKOUT_UNBOUND and the job stays queued until a person binds one.
        WHEN NOT EXISTS (
          SELECT 1 FROM fresh_capable_runners
          WHERE project_id = j.project_id AND claim_capable AND has_checkout
        ) THEN 'checkout_unbound'
        -- the pool offers a job acting as the box only to a box whose credentials reach its project
        -- (FB-78, ISS-267), so where none does it stays queued until a person fences a box's credential to it.
        WHEN ${actsAsTheBoxSql(sql`j`)}
          AND NOT EXISTS (
            SELECT 1 FROM fresh_capable_runners
            WHERE project_id = j.project_id AND claim_capable AND has_checkout AND ${reaches}
          )
          THEN 'token_cannot_reach'
        -- ISS-1128 — a question about the JOB: may anything that could claim
        -- take it. Since the label became a preference, and since ISS-1275 made
        -- no preference admit the pool, that leaves one shape: the production
        -- binding's label is carried only by a box the dispatch pool excludes
        -- (at its limit, workspace not ready, or disabled). A box that merely carries the
        -- wrong label is ordinary routing and waits on nobody, and a project
        -- that declares nothing is not waiting either.
        WHEN j.type = 'release_batch'
          AND NOT EXISTS (
            SELECT 1 FROM fresh_capable_runners fcr
            WHERE fcr.project_id = j.project_id
              AND fcr.claim_capable AND ${runnerMayTakeJob(sql`fcr.labels`)}
          )
          THEN 'release_label_missing'
        ELSE NULL
      END`;
}

export interface RunnerAvailability {
  /** Runners the picker considers selectable at all (online, fresh, not
   *  rate-limited, device not disabled). Zero ⇒ gate reason `runner_stale`. */
  total: number;
}

/**
 * How many runners the picker can currently choose from in `projectId`.
 *
 * Reads the picker's OWN `fresh_capable_runners` CTE, so no caller has to
 * restate the six-clause availability rule.
 */
export async function freshRunnerAvailability(projectId: string): Promise<RunnerAvailability> {
  const { ctes } = buildBarrierFragments({
    projectIds: [projectId],
    livenessSeconds: Math.floor(dispatchLivenessMs() / 1000),
  });
  const rows = await db.execute<{ total: number }>(sql`
    WITH ${ctes}
    SELECT COUNT(*) FILTER (WHERE claim_capable)::int AS total
    FROM fresh_capable_runners
  `);
  return { total: Number(rows[0]?.total ?? 0) };
}

/** The runners of these projects whose box's live credentials reach that project (`credentials:deviceReach`). */
async function runnersWhoseBoxReaches(projectIds: readonly string[]): Promise<string[]> {
  const rows = await db.execute<{ id: string; project_id: string; device_id: string }>(sql`
    SELECT r.id, r.project_id, r.device_id FROM runners r
    WHERE r.project_id IN (${sql.join(
      projectIds.map((id) => sql`${id}`),
      sql`, `,
    )})
  `);
  const reachOf = await deviceReach(rows.map((r) => r.device_id));
  return rows.filter((r) => fenceReaches(reachOf(r.device_id), r.project_id)).map((r) => r.id);
}

/** A job held because no capable box was free (`jobs/hold.ts`): the one hold this read also names a gate for. */
const heldForWantOfDevice = sql`(j.status = 'held' AND j.payload -> ${sql.raw(`'${HOLD_PAYLOAD_KEY}'`)} ->> 'reason' = 'all_devices_exhausted')`;

/**
 * Why dispatch skips each queued job of these projects, by job id, and what a job held for want of
 * a device waits on: the same box gates, so the owner reads both alike.
 */
export async function gateReasonsForQueuedJobsIn(
  projectIds: readonly string[],
): Promise<Map<string, GateSkipReason>> {
  // each project's jobs are read for every project asked before the quiet point (ISS-1070 r6):
  // every arm is correlated on the job's own project, so a project read beside others reads alike
  const held = await memoizedPerProject('queuedGateReasons', projectIds, gateReasonsRead);
  return new Map([...held.values()].flatMap((reasons) => [...reasons]));
}

async function gateReasonsRead(
  ids: readonly string[],
): Promise<Map<string, Map<string, GateSkipReason>>> {
  const out = new Map<string, Map<string, GateSkipReason>>(ids.map((id) => [id, new Map()]));
  if (ids.length === 0) return out;

  const { ctes, predicates } = buildBarrierFragments({
    projectIds: ids,
    livenessSeconds: Math.floor(dispatchLivenessMs() / 1000),
  });

  const reaching = await runnersWhoseBoxReaches(ids);
  const rows = await db.execute<{ id: string; project_id: string; reason: string | null }>(sql`
    WITH ${ctes}
    SELECT j.id, j.project_id, ${buildGateReasonCase(predicates, reaching)} AS reason
    FROM jobs j
    LEFT JOIN issues i ON i.id = j.issue_id
    JOIN pipeline_runs r ON r.id = j.pipeline_run_id
    WHERE j.project_id IN (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )})
      AND (j.status = 'queued' OR ${heldForWantOfDevice})
  `);

  for (const row of rows) {
    if (row.reason !== null) out.get(row.project_id)?.set(row.id, row.reason as GateSkipReason);
  }
  return out;
}
