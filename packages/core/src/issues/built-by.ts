
import {
  RUN_GROUP_METADATA_KEY,
  RUN_ISSUE_STATUSES_METADATA_KEY,
  RUN_SESSION_KIND,
} from '@forge/contracts/agent-sessions';
import { ISSUE_DISPATCH_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import { type SQL, sql } from 'drizzle-orm';
import { terminalAgentSessionStatuses } from '../db/session-vocabulary.js';
import { canonicalIssueKeySql, runGroupHolds } from '../lib/issue-run-group.js';
import { designOnlyMarkSql } from './design-delivery.js';
import { JUDGING_RUN_ROLES } from './issue-resting.js';

const TERMINAL = sql.join(
  terminalAgentSessionStatuses.map((s) => sql`${s}`),
  sql`, `,
);

const LANDED_LIST = sql.join(
  ISSUE_DISPATCH_TERMINAL_STATUSES.map((s) => sql`${s}`),
  sql`, `,
);

export const OWED_VERDICTS_REOPEN_CUTOFF = '2026-10-27T00:00:00Z';

// Priced amnesty: no declaration names a role, so a run declared over a pre-cut-off reopen reads as judging;
// the clause is deleted once no issue stands at such a reopen. The slack covers a run row stamped just before it.
const REOPEN_DECLARATION_SLACK = sql.raw(`interval '10 minutes'`);

function owedVerdictsReopenSql(issueId: SQL): SQL<boolean> {
  const declared = sql`(r.created_at + ${REOPEN_DECLARATION_SLACK})`;
  return sql<boolean>`EXISTS (
    SELECT 1 FROM kernel_transitions t JOIN issues ai ON ai.id = ${issueId}
     WHERE t.entity = 'issue' AND t.entity_id = ${issueId}
       AND t.to_status = 'reopen' AND t.from_status = 'awaiting_release'
       AND t.created_at < ${OWED_VERDICTS_REOPEN_CUTOFF}::timestamptz
       AND t.created_at <= ${declared}
       AND NOT EXISTS (
         SELECT 1 FROM kernel_transitions later
          WHERE later.entity = 'issue' AND later.entity_id = ${issueId}
            AND later.to_status = 'reopen' AND later.created_at > t.created_at
            AND later.created_at <= ${declared})
       AND ai.merged_commit_sha IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM criterion_verdicts fv JOIN issue_criteria fc ON fc.id = fv.criterion_id
          WHERE fc.issue_id = ${issueId} AND fv.verdict = 'fail' AND fv.created_at <= t.created_at)
       AND NOT EXISTS (
         SELECT 1 FROM issue_check_runs bk
          WHERE bk.issue_id = ${issueId} AND bk.kind <> 'review' AND bk.created_at > t.created_at)
  )`;
}

const REVIEW_ROLE_LIST = sql.join(
  Object.entries(JUDGING_RUN_ROLES)
    .filter(([, judge]) => judge === 'review')
    .map(([role]) => sql`${role}`),
  sql`, `,
);

export function reviewRunSql(metadata: SQL): SQL<boolean> {
  return sql<boolean>`COALESCE(
    regexp_replace(${metadata} ->> 'role', '^.*:', '') IN (${REVIEW_ROLE_LIST}), false)`;
}

function declaredToReviewSql(session: SQL): SQL<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM agent_sessions js JOIN pipeline_runs jr ON jr.id = js.pipeline_run_id
     WHERE js.id = ${session} AND js.kind = ${RUN_SESSION_KIND}
       AND ${reviewRunSql(sql`jr.metadata`)}
  )`;
}

const keyOf = (issueId: SQL) =>
  sql`(SELECT ${canonicalIssueKeySql(sql`bi.iss_seq`)} FROM issues bi WHERE bi.id = ${issueId})`;

const runHoldsIssue = (issueId: SQL) =>
  sql`r.project_id = (SELECT bp.project_id FROM issues bp WHERE bp.id = ${issueId})
       AND ${runGroupHolds(sql`r.metadata`, keyOf(issueId))}`;

function builderCandidatesSql(issueId: SQL): SQL {
  return sql`(
    SELECT k.run_session_id FROM issue_check_runs k
     WHERE k.issue_id = ${issueId} AND k.kind <> 'review' AND k.run_session_id IS NOT NULL
    UNION ALL
    SELECT ds.id FROM agent_sessions ds JOIN pipeline_runs r ON r.id = ds.pipeline_run_id
     WHERE ds.kind = ${RUN_SESSION_KIND} AND ${runHoldsIssue(issueId)}
    UNION ALL
    SELECT l.session_id FROM issue_leases l JOIN issues bi ON bi.id = ${issueId}
     WHERE l.project_id = bi.project_id AND l.issue_key = ${canonicalIssueKeySql(sql`bi.iss_seq`)}
  )`;
}

export function builderCandidatesAcrossSql(issues: SQL): SQL {
  const group = sql`r.metadata -> ${RUN_GROUP_METADATA_KEY}`;
  return sql`(SELECT COALESCE(jsonb_object_agg(q.issue_id, q.sessions), '{}'::jsonb) FROM (
    SELECT bc.issue_id::text AS issue_id, jsonb_agg(DISTINCT bc.session_id) AS sessions FROM (
      SELECT k.issue_id, k.run_session_id AS session_id FROM issue_check_runs k
       WHERE k.issue_id IN ${issues} AND k.kind <> 'review' AND k.run_session_id IS NOT NULL
      UNION ALL
      SELECT bi.id, ds.id FROM pipeline_runs r
        CROSS JOIN LATERAL (
          SELECT jsonb_array_elements_text(${group}) WHERE jsonb_typeof(${group}) = 'array'
          UNION ALL SELECT jsonb_object_keys(${group}) WHERE jsonb_typeof(${group}) = 'object'
          UNION ALL SELECT ${group} #>> '{}' WHERE jsonb_typeof(${group}) = 'string'
        ) g(key)
        JOIN issues bi ON bi.project_id = r.project_id AND ${canonicalIssueKeySql(sql`bi.iss_seq`)} = g.key
        JOIN agent_sessions ds ON ds.pipeline_run_id = r.id AND ds.kind = ${RUN_SESSION_KIND}
       WHERE bi.id IN ${issues}
         AND r.project_id IN (SELECT bp.project_id FROM issues bp WHERE bp.id IN ${issues})
      UNION ALL
      SELECT bi.id, l.session_id FROM issue_leases l
        JOIN issues bi ON l.project_id = bi.project_id
                      AND l.issue_key = ${canonicalIssueKeySql(sql`bi.iss_seq`)}
       WHERE bi.id IN ${issues}
    ) bc GROUP BY bc.issue_id
  ) q)`;
}

// A reopen means the work is built again, so a run declared over it builds, whatever merge stands from before.
const mergedBeforeDeclared = (issueId: SQL) =>
  sql`COALESCE((
    SELECT mi.merged_at < r.created_at
       AND NOT ${designOnlyMarkSql(sql`mi`)}
       AND NOT EXISTS (
         SELECT 1 FROM kernel_transitions rt
          WHERE rt.entity = 'issue' AND rt.entity_id = mi.id AND rt.to_status = 'reopen'
            AND rt.created_at > mi.merged_at AND rt.created_at <= r.created_at)
      FROM issues mi WHERE mi.id = ${issueId}), false)`;

function builtBySessionSql(issueId: SQL, session: SQL): SQL<boolean> {
  const key = keyOf(issueId);
  const opened = sql`(r.metadata -> ${RUN_ISSUE_STATUSES_METADATA_KEY} ->> ${key})`;
  const declaredAfterLanding = sql`EXISTS (
    SELECT 1 FROM agent_sessions ds JOIN pipeline_runs r ON r.id = ds.pipeline_run_id
     WHERE ds.id = ${session} AND ds.kind = ${RUN_SESSION_KIND}
       AND ${runHoldsIssue(issueId)}
       AND (${opened} IN (${LANDED_LIST})
            OR (${opened} <> 'reopen' AND ${mergedBeforeDeclared(issueId)})
            OR (${opened} = 'reopen' AND ${owedVerdictsReopenSql(issueId)}))
  )`;
  return sql<boolean>`(
    EXISTS (
      SELECT 1 FROM issue_check_runs k
       WHERE k.issue_id = ${issueId} AND k.kind <> 'review' AND k.run_session_id = ${session}
    )
    OR (NOT ${declaredToReviewSql(session)} AND (
      EXISTS (
        SELECT 1 FROM agent_sessions ds JOIN pipeline_runs r ON r.id = ds.pipeline_run_id
         WHERE ds.id = ${session} AND ds.kind = ${RUN_SESSION_KIND}
           AND ${runHoldsIssue(issueId)}
           AND COALESCE(${opened}, '') NOT IN (${LANDED_LIST})
           AND NOT (COALESCE(${opened}, '') <> 'reopen' AND ${mergedBeforeDeclared(issueId)})
           AND NOT (COALESCE(${opened}, '') = 'reopen' AND ${owedVerdictsReopenSql(issueId)})
      )
      OR (EXISTS (
        SELECT 1 FROM issue_leases l JOIN issues bi ON bi.id = ${issueId}
         WHERE l.session_id = ${session} AND l.project_id = bi.project_id
           AND l.issue_key = ${canonicalIssueKeySql(sql`bi.iss_seq`)}
      ) AND NOT ${declaredAfterLanding})
    ))
  )`;
}

export function declaredBeforeLandingSql(issueId: SQL, session: SQL): SQL<string | null> {
  const key = keyOf(issueId);
  const opened = sql`(r.metadata -> ${RUN_ISSUE_STATUSES_METADATA_KEY} ->> ${key})`;
  return sql<string | null>`(
    SELECT ${opened} FROM agent_sessions ds JOIN pipeline_runs r ON r.id = ds.pipeline_run_id
     WHERE ds.id = ${session} AND ds.kind = ${RUN_SESSION_KIND}
       AND ${runHoldsIssue(issueId)}
       AND NOT ${reviewRunSql(sql`r.metadata`)}
       AND ${opened} IS NOT NULL
       AND ${opened} NOT IN (${LANDED_LIST})
       AND NOT (${opened} <> 'reopen' AND ${mergedBeforeDeclared(issueId)})
       AND NOT (${opened} = 'reopen' AND ${owedVerdictsReopenSql(issueId)})
       AND NOT EXISTS (
         SELECT 1 FROM issue_check_runs k
          WHERE k.issue_id = ${issueId} AND k.kind <> 'review' AND k.run_session_id = ${session})
     LIMIT 1
  )`;
}

export function verdictByBuilderSql(args: {
  issueId: SQL;
  authorUser: SQL;
  authorDevice: SQL;
  at: SQL;
  runSession: SQL;
  candidates?: SQL;
}): SQL<boolean> {
  const { issueId, authorUser, authorDevice, at, runSession } = args;
  const candidates = args.candidates
    ? sql`(SELECT c.id::uuid FROM jsonb_array_elements_text(${args.candidates} -> (${issueId})::text) AS c(id))`
    : builderCandidatesSql(issueId);
  return sql<boolean>`(
    (${runSession} IS NOT NULL AND ${builtBySessionSql(issueId, runSession)})
    OR (${runSession} IS NULL AND ${authorDevice} IS NOT NULL AND EXISTS (
      SELECT 1 FROM ${candidates} AS b(id) JOIN agent_sessions s ON s.id = b.id
       WHERE s.device_id = ${authorDevice}
         -- a building session live on the box when the verdict was recorded
         AND s.created_at <= ${at}
         AND (s.status NOT IN (${TERMINAL}) OR s.updated_at >= ${at})
         AND ${builtBySessionSql(issueId, sql`s.id`)}
    ))
    OR (${runSession} IS NULL AND ${authorDevice} IS NULL AND EXISTS (
      SELECT 1 FROM issue_check_runs k
       WHERE k.issue_id = ${issueId} AND k.kind <> 'review'
         AND k.run_session_id IS NULL AND k.recorded_by = ${authorUser}
    ))
  )`;
}
