import { BASE_MERGE_STATE } from '@forge/contracts/issue-machine';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { idList } from '../db/raw-sql.js';
import { foldLanes, foldSessionFailures } from './pulse-folds.js';
import { PULSE_QUALITY_WINDOW_DAYS, type PulseQuality } from './pulse-types.js';

const windowExpr = sql`now() - (${PULSE_QUALITY_WINDOW_DAYS}::int * interval '1 day')`;

/**
 * Finished issues split by whether anything says the code actually shipped.
 */
async function readFinished(scope: ReturnType<typeof idList>) {
  const [row] = (await db.execute(sql`
    WITH scope_issues AS (
      SELECT i.id, i.status, i.merged_at, i.reopen_count
      FROM issues i WHERE i.project_id IN (${scope})
    ), evidence AS (
      SELECT a.issue_id,
             bool_or(a.payload ->> 'to' = ${BASE_MERGE_STATE}) AS reached_merge_state,
             bool_or(a.payload ->> 'to' = 'closed' AND a.created_at = s.merged_at)
               AS stamped_by_close_itself
      FROM activity_log a
      JOIN scope_issues s ON s.id = a.issue_id
      WHERE a.action = 'issue.statusChanged'
      GROUP BY a.issue_id
    ), judged AS (
      SELECT s.status, s.reopen_count,
             (coalesce(e.reached_merge_state, false)
              OR (s.merged_at IS NOT NULL AND NOT coalesce(e.stamped_by_close_itself, false)))
               AS shipped
      FROM scope_issues s
      LEFT JOIN evidence e ON e.issue_id = s.id
    )
    SELECT
      count(*) FILTER (WHERE status = 'closed' AND shipped)::int AS merged,
      count(*) FILTER (WHERE status = 'closed' AND NOT shipped)::int AS closed_unmerged,
      count(*) FILTER (WHERE status = 'dropped')::int AS dropped,
      count(*) FILTER (WHERE reopen_count > 0)::int AS reopened_issues,
      coalesce(sum(reopen_count), 0)::int AS reopen_events
    FROM judged
  `)) as unknown as Array<{
    merged: number;
    closed_unmerged: number;
    dropped: number;
    reopened_issues: number;
    reopen_events: number;
  }>;
  return (
    row ?? {
      merged: 0,
      closed_unmerged: 0,
      dropped: 0,
      reopened_issues: 0,
      reopen_events: 0,
    }
  );
}

async function readRework(scope: ReturnType<typeof idList>) {
  const rows = (await db.execute(sql`
    SELECT type, count(*)::int AS n
    FROM jobs
    WHERE project_id IN (${scope}) AND type IN ('fix', 'code') AND queued_at >= ${windowExpr}
    GROUP BY type
  `)) as unknown as Array<{ type: string; n: number }>;
  const by = new Map(rows.map((r) => [r.type, Number(r.n)]));
  return { fix: by.get('fix') ?? 0, code: by.get('code') ?? 0 };
}

async function readLanes(scope: ReturnType<typeof idList>) {
  const rows = (await db.execute(sql`
    SELECT kind,
           count(*) FILTER (WHERE status = 'failed')::int AS failed,
           count(*)::int AS total
    FROM pipeline_runs
    WHERE project_id IN (${scope}) AND started_at >= ${windowExpr}
    GROUP BY kind
  `)) as unknown as Array<{ kind: string; failed: number; total: number }>;
  return foldLanes(
    rows.map((r) => ({ kind: r.kind, failed: Number(r.failed), total: Number(r.total) })),
  );
}

/**
 * Failed agent sessions of the window, by the cause that killed them.
 */
async function readSessionFailures(scope: ReturnType<typeof idList>) {
  const rows = (await db.execute(sql`
    SELECT failure_reason AS reason, count(*)::int AS n
    FROM agent_sessions
    WHERE project_id IN (${scope}) AND status = 'failed' AND created_at >= ${windowExpr}
      AND failure_reason IS DISTINCT FROM 'user_cancelled'
      AND failure_reason IS DISTINCT FROM 'pipeline_cancelled'
    GROUP BY 1
  `)) as unknown as Array<{ reason: string | null; n: number }>;
  return foldSessionFailures(rows.map((r) => ({ reason: r.reason, count: Number(r.n) })));
}

/** Per job type: how many ran, and how long the middle one took. */
async function readPipelineFlow(scope: ReturnType<typeof idList>) {
  const rows = (await db.execute(sql`
    SELECT type, count(*)::int AS n,
           percentile_disc(0.5) WITHIN GROUP (
             ORDER BY extract(epoch FROM (finished_at - coalesce(dispatched_at, queued_at)))
           ) AS median_seconds
    FROM jobs
    WHERE project_id IN (${scope}) AND queued_at >= ${windowExpr} AND finished_at IS NOT NULL
    GROUP BY type
  `)) as unknown as Array<{ type: string; n: number; median_seconds: string | number | null }>;
  return rows.map((r) => ({
    type: r.type,
    count: Number(r.n),
    medianSeconds:
      r.median_seconds == null ? null : Math.max(0, Math.round(Number(r.median_seconds))),
  }));
}

export async function readPulseQuality(projectIds: string[]): Promise<PulseQuality> {
  const scope = idList(projectIds);
  const [finished, rework, runFailure, sessionFailures, pipelineFlow] = await Promise.all([
    readFinished(scope),
    readRework(scope),
    readLanes(scope),
    readSessionFailures(scope),
    readPipelineFlow(scope),
  ]);

  return {
    finished: {
      merged: Number(finished.merged),
      closedUnmerged: Number(finished.closed_unmerged),
      dropped: Number(finished.dropped),
    },
    reopened: {
      issues: Number(finished.reopened_issues),
      events: Number(finished.reopen_events),
    },
    rework,
    runFailure,
    sessionFailures,
    pipelineFlow,
  };
}
