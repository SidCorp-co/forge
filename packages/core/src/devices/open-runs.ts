// A device's open runs with their checkout counts and newest sign of work (ISS-2396 c1).

import {
  RUN_ISSUES_METADATA_KEY,
  RUN_REQUEST_METADATA_KEY,
  RUN_SESSION_KIND,
  runRequestOf,
} from '@forge/contracts/agent-sessions';
import { type DeviceOpenRun, RUN_PROGRESS_METADATA_KEY } from '@forge/contracts/run-verdict';
import { STARTED_SESSION_STATUSES } from '@forge/contracts/session-machine';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { rowsOf } from '../db/raw-sql.js';
import { WORK_SIGN_METADATA_KEY } from './silent-run-reaper.js';
import { signOfRow } from './silent-run-verdict.js';

interface OpenRunRow extends Record<string, unknown> {
  run_id: string;
  name: string | null;
  project_id: string;
  slug: string;
  project_name: string;
  issue_keys: string[] | null;
  request: unknown;
  created_at: string;
  progress: {
    unpushedCommits?: number | null;
    changedFiles?: number | null;
    readAt?: string;
  } | null;
}

const iso = (v: unknown): string => new Date(String(v)).toISOString();

export function openRunOf(row: OpenRunRow): DeviceOpenRun {
  const issueKeys = row.issue_keys ?? [];
  const sign = signOfRow(row);
  if (!sign) throw new Error(`run ${row.run_id} has no declaration time`);
  const p = row.progress;
  const request = runRequestOf(row.request);
  return {
    runId: row.run_id,
    name: row.name ?? (issueKeys.length > 0 ? issueKeys.join(', ') : 'Unnamed run'),
    project: { id: row.project_id, slug: row.slug, name: row.project_name },
    issueKeys,
    request: request && { id: request.id, rid: request.rid, thread: request.thread },
    declaredAt: iso(row.created_at),
    progress:
      p?.readAt === undefined
        ? null
        : {
            unpushedCommits: p.unpushedCommits ?? null,
            changedFiles: p.changedFiles ?? null,
            readAt: iso(p.readAt),
          },
    lastActivity: { at: sign.at.toISOString(), kind: sign.kind },
  };
}

export async function listDeviceOpenRuns(deviceId: string): Promise<DeviceOpenRun[]> {
  const rows = rowsOf<OpenRunRow>(
    await db.execute(sql`
      SELECT r.id::text AS run_id, COALESCE(s.run_name, s.title) AS name,
             p.id::text AS project_id, p.slug, p.name AS project_name,
             r.metadata -> ${RUN_ISSUES_METADATA_KEY} AS issue_keys,
             r.metadata -> ${RUN_REQUEST_METADATA_KEY} AS request,
             r.metadata -> ${RUN_PROGRESS_METADATA_KEY} AS progress,
             s.created_at, s.started_at,
             (SELECT max(t.created_at) FROM agent_session_turns t WHERE t.agent_session_id = s.id) AS last_turn_at,
             (SELECT max(l.acquired_at) FROM issue_leases l WHERE l.session_id = s.id) AS last_lease_at,
             (r.metadata -> ${WORK_SIGN_METADATA_KEY} ->> 'at')::timestamptz AS work_at,
             r.metadata -> ${WORK_SIGN_METADATA_KEY} ->> 'kind' AS work_kind
        FROM agent_sessions s
        JOIN pipeline_runs r ON r.id = s.pipeline_run_id
        JOIN projects p ON p.id = s.project_id
       WHERE s.device_id = ${deviceId}
         AND s.kind = ${RUN_SESSION_KIND}
         AND s.status IN (${sql.join(
           STARTED_SESSION_STATUSES.map((h) => sql`${h}`),
           sql`, `,
         )})
       ORDER BY s.created_at, s.id`),
  );
  const seen = new Set<string>();
  return rows.filter((r) => !seen.has(r.run_id) && seen.add(r.run_id)).map(openRunOf);
}
