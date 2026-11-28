/**
 * The work a master agent may take, and the raw facts it needs to order it.
 *
 * The pool applies no ordering policy and no dependency gate. It answers
 * "what exists and what is true about it"; the master answers "what to run".
 */

import { type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { requiredOfJobSql, runnerMayTakeJob, runnerMeetsSql } from '../runners/index.js';
import { ADMITTED_RUNNER, boxReachSql } from './pool-admission.js';

export type PoolRelation = {
  kind: string;
  dependsOnKey: string | null;
  blockerStatus: string | null;
  blockerMergedAt: string | null;
  edgeValidUntil: string | null;
};

export type PoolEntry = {
  jobId: string;
  type: string;
  issueId: string | null;
  issueKey: string | null;
  title: string | null;
  description: string | null;
  priority: string | null;
  category: string | null;
  status: string | null;
  ageMinutes: number;
  attempts: number;
  relations: PoolRelation[];
  heldBy: string | null;
  /** The attempt this job retries: a box holds the retry back while that attempt's pane stands (ISS-1351). */
  retryOf: string | null;
};

/**
 * The relations column every surface a master reads carries, for the issue `issueId` names: the
 * one definition of the shape `PoolRelation` types.
 */
export function relationsFor(issueId: SQL): SQL {
  return sql`
  COALESCE((
    SELECT json_agg(json_build_object(
      'kind', d.kind,
      'dependsOnKey', coalesce(bp.issue_prefix, 'ISS') || '-' || b.iss_seq,
      'blockerStatus', b.status,
      'blockerMergedAt', b.merged_at,
      'edgeValidUntil', d.valid_until
    ))
    FROM issue_dependencies d
    JOIN issues b ON b.id = d.from_issue_id
    JOIN projects bp ON bp.id = b.project_id
    WHERE d.to_issue_id = ${issueId}
  ), '[]'::json) AS relations
`;
}

/**
 * Claimable work for one device, newest-blocking-facts included.
 *
 * `limit` bounds the read only — taking any of it is a separate `claim`.
 */
export async function readPool(args: {
  deviceId: string;
  projectId?: string | undefined;
  limit: number;
}): Promise<PoolEntry[]> {
  const projectFilter = args.projectId ? sql`AND j.project_id = ${args.projectId}` : sql``;

  const rows = (await db.execute(sql`
    SELECT j.id, j.type, j.issue_id, j.attempts, j.held_by, j.retry_of,
           EXTRACT(EPOCH FROM (now() - j.queued_at)) / 60 AS age_minutes,
           i.iss_seq, i.title, i.description, i.priority, i.category, i.status,
           ipj.issue_prefix,
           ${relationsFor(sql.raw('j.issue_id'))}
    FROM jobs j
    JOIN pipeline_runs pr ON pr.id = j.pipeline_run_id
    JOIN runners r ON r.project_id = j.project_id AND r.device_id = ${args.deviceId}
    LEFT JOIN issues i ON i.id = j.issue_id
    JOIN projects ipj ON ipj.id = j.project_id
    WHERE j.status = 'queued'
      AND ${ADMITTED_RUNNER}
      AND ${runnerMayTakeJob()}
      AND ${runnerMeetsSql('r', requiredOfJobSql('j'))}
      AND ${await boxReachSql(args.deviceId)}
      AND pr.status = 'running'
      AND j.held_by IS NULL
      AND (j.retry_after_at IS NULL OR j.retry_after_at <= now())
      AND NOT EXISTS (
        SELECT 1 FROM jobs other
        WHERE other.issue_id = j.issue_id
          AND other.id <> j.id
          AND other.status IN ('dispatched','held')
      )
      ${projectFilter}
    GROUP BY j.id, i.iss_seq, i.title, i.description, i.priority, i.category, i.status, ipj.issue_prefix
    -- A release lane (FB-74): a release_batch job is read before any other queued work, so a
    -- long onboarding analysis queued earlier never holds a release behind it.
    ORDER BY (j.type = 'release_batch') DESC, j.queued_at ASC
    LIMIT ${args.limit}
  `)) as unknown as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    jobId: String(row.id),
    type: String(row.type),
    issueId: (row.issue_id as string | null) ?? null,
    issueKey:
      row.iss_seq == null
        ? null
        : formatIssueRef(row.issue_prefix as string | null, Number(row.iss_seq)),
    title: (row.title as string | null) ?? null,
    description: (row.description as string | null) ?? null,
    priority: (row.priority as string | null) ?? null,
    category: (row.category as string | null) ?? null,
    status: (row.status as string | null) ?? null,
    ageMinutes: Number(row.age_minutes ?? 0),
    attempts: Number(row.attempts ?? 1),
    relations: (row.relations as PoolRelation[] | null) ?? [],
    heldBy: (row.held_by as string | null) ?? null,
    retryOf: (row.retry_of as string | null) ?? null,
  }));
}
