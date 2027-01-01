// A count of slots moves only when a holder ends, so its stretch starts at the latest end, else the master's start (REQ-148 BC-2).

import { MASTER_SESSION_KIND, RUN_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { STARTED_SESSION_STATUSES } from '@forge/contracts/session-machine';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsOf } from '../db/raw-sql.js';
import { terminalAgentSessionStatuses } from '../db/schema.js';
import { builderRunSql } from './runs-in-use.js';

export interface SlotStretch {
  builders: number;
  since: string;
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
