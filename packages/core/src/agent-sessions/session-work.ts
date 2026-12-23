// The issues each run session of a page works, as its row names them (ISS-2094 criterion 16): the
// sessions index reads a run by what it works on, never by the keys its box titled it with.

import { RUN_GROUP_METADATA_KEY, RUN_SESSION_KIND } from '@forge/contracts/agent-sessions';
import type { RunWorkIssue } from '@forge/contracts/run-work';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsOf, uuidArray } from '../db/raw-sql.js';
import { issueParentSql, runWorkIssue } from '../lib/run-work.js';

interface SessionWorkRow {
  session_id: string;
  issue_prefix: string | null;
  iss_seq: number;
  title: string;
  parent: unknown;
}

/** The issues of each run session among `sessions`, in the order its run was opened over; one statement for the page. */
export async function workOfSessions(
  sessions: readonly { id: string; kind: string | null }[],
): Promise<Map<string, RunWorkIssue[]>> {
  const work = new Map<string, RunWorkIssue[]>();
  const ids = sessions.filter((s) => s.kind === RUN_SESSION_KIND).map((s) => s.id);
  if (ids.length === 0) return work;
  const group = sql`r.metadata -> ${RUN_GROUP_METADATA_KEY}`;
  const rows = rowsOf<SessionWorkRow>(
    await db.execute(sql`
      SELECT s.id AS session_id, p.issue_prefix, i.iss_seq, i.title, ${issueParentSql(sql`i`)} AS parent
        FROM agent_sessions s
        JOIN pipeline_runs r ON r.id = s.pipeline_run_id
        JOIN projects p ON p.id = r.project_id
        CROSS JOIN LATERAL jsonb_array_elements_text(
          CASE WHEN jsonb_typeof(${group}) = 'array' THEN ${group} ELSE '[]'::jsonb END)
          WITH ORDINALITY AS k(key, n)
        JOIN issues i ON i.project_id = r.project_id
         AND i.iss_seq = substring(k.key FROM '^[A-Za-z][A-Za-z0-9]*-([0-9]{1,9})$')::int
       WHERE s.id = ANY(${uuidArray(ids)})
       ORDER BY s.id, k.n`),
  );
  for (const row of rows) {
    const own = work.get(row.session_id) ?? [];
    own.push(runWorkIssue(row.issue_prefix, row));
    work.set(row.session_id, own);
  }
  return work;
}
