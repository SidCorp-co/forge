import { RUN_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { STARTED_SESSION_STATUSES } from '@forge/contracts/session-machine';
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { rowsOf } from '../db/raw-sql.js';

export interface RunsInUse {
  runs: number;
  /** Of `runs`, the builders: a run declared as `qa` or `reviewer` judges, and no builder limit counts it (ISS-1662). */
  builders: number;
}

export async function runsInUse(
  executor: Pick<Tx, 'execute'>,
  deviceId: string,
): Promise<Map<string, RunsInUse>> {
  const rows = rowsOf<{ project_id: string; runs: number; builders: number }>(
    await executor.execute(sql`
      SELECT s.project_id::text AS project_id, count(*)::int AS runs,
             (count(*) FILTER (WHERE COALESCE(r.metadata ->> 'role', '')
                !~ '^([a-z][a-z0-9-]*:)?(qa|reviewer)$'))::int AS builders
        FROM agent_sessions s LEFT JOIN pipeline_runs r ON r.id = s.pipeline_run_id
       WHERE s.device_id = ${deviceId}
         AND s.kind = ${RUN_SESSION_KIND}
         AND s.status IN (${sql.join(
           STARTED_SESSION_STATUSES.map((h) => sql`${h}`),
           sql`, `,
         )})
         AND s.project_id IS NOT NULL
       GROUP BY s.project_id`),
  );
  return new Map(rows.map((r) => [r.project_id, { runs: r.runs, builders: r.builders }]));
}
