// The box a queued release job waits on (ISS-2244, FB-1427): the job panes it holds against its
// `max_job_panes`, and the job's place among the release jobs queued there, oldest first. While one
// waits, the box refuses every other prepare (`devices/release-waits.ts`), so it starts on the next
// pane freed; this read says so on the release's page instead of "waiting for a free slot".

import { MASTER_SESSION_KIND } from '@forge/contracts/agent-sessions';
import type { ReleaseJobWaitView } from '@forge/contracts/releases';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsOf, uuidArray } from '../db/raw-sql.js';
import { terminalAgentSessionStatuses } from '../db/schema.js';
import { OCCUPYING } from '../devices/index.js';

const TERMINAL = sql.join(
  terminalAgentSessionStatuses.map((s) => sql`${s}`),
  sql`, `,
);

/** A live master of `project` on `device`: the box a release job of that project waits on. */
const masterOn = (project: ReturnType<typeof sql>, device: ReturnType<typeof sql>) => sql`EXISTS (
  SELECT 1 FROM agent_sessions m
   WHERE m.project_id = ${project} AND m.device_id = ${device}
     AND m.kind = ${MASTER_SESSION_KIND} AND m.status NOT IN (${TERMINAL}))`;

const QUEUED_RELEASE = sql`q.type = 'release_batch' AND q.status = 'queued' AND q.held_by IS NULL`;

export async function releaseJobWaits(
  jobIds: readonly string[],
): Promise<Map<string, ReleaseJobWaitView>> {
  if (jobIds.length === 0) return new Map();
  const rows = rowsOf<{
    job_id: string;
    box: string;
    max: number | null;
    in_use: number;
    position: number;
    queued: number;
  }>(
    await db.execute(sql`
      WITH waiting AS (
        SELECT DISTINCT ON (w.id) w.id AS job_id, w.queued_at, s.device_id
          FROM jobs w
          JOIN agent_sessions s ON s.project_id = w.project_id AND s.device_id IS NOT NULL
           AND s.kind = ${MASTER_SESSION_KIND} AND s.status NOT IN (${TERMINAL})
         WHERE w.id = ANY(${uuidArray(jobIds)})
         ORDER BY w.id, s.created_at DESC
      )
      SELECT b.job_id::text AS job_id, d.name AS box, d.max_job_panes AS max,
        (SELECT count(*) FROM jobs j LEFT JOIN pipeline_runs pr ON pr.id = j.pipeline_run_id
          WHERE j.device_id = b.device_id AND ${OCCUPYING})::int AS in_use,
        (SELECT count(*) FROM jobs q WHERE ${QUEUED_RELEASE}
            AND (q.queued_at, q.id) <= (b.queued_at, b.job_id)
            AND ${masterOn(sql`q.project_id`, sql`b.device_id`)})::int AS position,
        (SELECT count(*) FROM jobs q WHERE ${QUEUED_RELEASE}
            AND ${masterOn(sql`q.project_id`, sql`b.device_id`)})::int AS queued
        FROM waiting b JOIN devices d ON d.id = b.device_id`),
  );
  return new Map(
    rows.map((r) => [
      String(r.job_id),
      {
        box: r.box,
        inUse: Number(r.in_use),
        max: r.max === null ? null : Number(r.max),
        position: Math.max(1, Number(r.position)),
        queued: Math.max(1, Number(r.queued)),
      },
    ]),
  );
}
