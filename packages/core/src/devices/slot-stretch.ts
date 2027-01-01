// How long a project's run slots on its master's box have stood as they are now (REQ-148 BC-2,
// ISS-2404 c4). A slot frees only when something holding it ends, so the stretch a count has held
// begins at the latest end, or at the master's own start where nothing ended since. `builders` reads
// builder runs alone, for a project whose `delivery.builders` caps them: a judge ending frees no
// builder slot there, and a steward job holds none.

import { MASTER_SESSION_KIND, RUN_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { STARTED_SESSION_STATUSES } from '@forge/contracts/session-machine';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsOf } from '../db/raw-sql.js';
import { terminalAgentSessionStatuses } from '../db/schema.js';
import { builderRunSql } from './runs-in-use.js';

export interface SlotStretch {
  /** Live builder runs of the project on the box. */
  builders: number;
  /** ISO 8601: since when every slot's count has held, counting runs and steward jobs. */
  since: string;
  /** ISO 8601: the same, counting builder runs alone. */
  buildersSince: string;
}

const list = (values: readonly string[]) =>
  sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );

export async function readSlotStretch(deviceId: string, projectId: string): Promise<SlotStretch> {
  const ended = list(terminalAgentSessionStatuses);
  const rows = rowsOf<{ builders: number; since: Date | string; builders_since: Date | string }>(
    await db.execute(sql`
      WITH m AS (
        SELECT min(COALESCE(s.started_at, s.created_at)) AS at FROM agent_sessions s
         WHERE s.project_id = ${projectId} AND s.device_id = ${deviceId}
           AND s.kind = ${MASTER_SESSION_KIND} AND s.status NOT IN (${ended})),
      runs AS (
        SELECT s.status, s.updated_at, ${builderRunSql('r')} AS builds
          FROM agent_sessions s LEFT JOIN pipeline_runs r ON r.id = s.pipeline_run_id
         WHERE s.project_id = ${projectId} AND s.device_id = ${deviceId}
           AND s.kind = ${RUN_SESSION_KIND})
      SELECT
        (SELECT count(*) FROM runs WHERE builds AND status IN (${list(STARTED_SESSION_STATUSES)}))::int AS builders,
        GREATEST(m.at,
          (SELECT max(updated_at) FROM runs WHERE status IN (${ended})),
          (SELECT max(j.finished_at) FROM jobs j
            WHERE j.project_id = ${projectId} AND j.device_id = ${deviceId} AND j.type = 'steward'),
          'epoch'::timestamptz) AS since,
        GREATEST(m.at,
          (SELECT max(updated_at) FROM runs WHERE builds AND status IN (${ended})),
          'epoch'::timestamptz) AS builders_since
        FROM m`),
  );
  const row = rows[0];
  const iso = (v: Date | string | undefined) => new Date(v ?? 0).toISOString();
  return {
    builders: row?.builders ?? 0,
    since: iso(row?.since),
    buildersSince: iso(row?.builders_since),
  };
}
