import { type SQL, sql } from 'drizzle-orm';

/** `closed` and recorded by a shipped release with no reopen since, even where a correction moved it off (ISS-2132). */
export function closedRecordedSql(issueId: SQL, projectId: SQL): SQL {
  const listed = (key: string) => sql`(r.release_roster -> ${key}) @> to_jsonb(${issueId}::text)`;
  return sql`EXISTS (
    SELECT 1 FROM pipeline_runs r
     WHERE r.project_id = ${projectId}
       AND r.release_version IS NOT NULL
       AND r.release_released_at IS NOT NULL
       AND (${listed('issueIds')} OR ${listed('rosterClosed')})
       AND NOT EXISTS (
         SELECT 1 FROM kernel_transitions t
          WHERE t.entity = 'issue' AND t.entity_id = ${issueId}::uuid
            AND t.to_status = 'reopen' AND t.created_at > r.release_released_at))`;
}
