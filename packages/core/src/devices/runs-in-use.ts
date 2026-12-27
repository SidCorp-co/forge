import { RUN_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { LIVE_PIPELINE_RUN_STATUSES } from '@forge/contracts/run-machine';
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

/** What holds a project's slots on a box, told apart from its runs standing (ISS-2284). */
export interface RunHolders {
  /** Run sessions whose run is live, so `runs/standing` lists them. */
  standing: number;
  /** Run sessions still running on the box whose run is over or gone, so `runs/standing` lists none. */
  unlisted: { name: string; run: string }[];
}

export async function runHolders(
  executor: Pick<Tx, 'execute'>,
  deviceId: string,
  projectId: string,
): Promise<RunHolders> {
  const rows = rowsOf<{ name: string; status: string | null; box_run: string | null; run: string | null }>(
    await executor.execute(sql`
      SELECT COALESCE(s.run_name, s.title, s.id::text) AS name, r.status,
             r.metadata ->> 'boxRunId' AS box_run, r.id::text AS run
        FROM agent_sessions s LEFT JOIN pipeline_runs r ON r.id = s.pipeline_run_id
       WHERE s.device_id = ${deviceId}
         AND s.project_id = ${projectId}
         AND s.kind = ${RUN_SESSION_KIND}
         AND s.status IN (${sql.join(
           STARTED_SESSION_STATUSES.map((h) => sql`${h}`),
           sql`, `,
         )})
       ORDER BY s.created_at, s.id`),
  );
  const live = new Set<string>(LIVE_PIPELINE_RUN_STATUSES);
  const listed = new Set<string>();
  const out: RunHolders = { standing: 0, unlisted: [] };
  for (const r of rows) {
    if (r.run && r.status && live.has(r.status) && !listed.has(r.run)) {
      listed.add(r.run);
      out.standing += 1;
      continue;
    }
    const why = r.run === null ? 'no run' : listed.has(r.run) ? 'a second session of one run' : `run ${r.status}`;
    out.unlisted.push({ name: r.name, run: r.box_run ? `box run ${r.box_run}, ${why}` : why });
  }
  return out;
}
