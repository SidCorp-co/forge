// The run that made each activity row (ISS-2415 c1): the one its payload names, else, for a
// verdict's record, the run its verdict row names, read as the criteria list reads it.

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { uuidArray } from '../db/raw-sql.js';
import type { ActivityRow } from './activity-read.js';

const VERDICT_RECORD = 'record.verdict';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Payload = { run?: unknown; fields?: Array<{ key?: unknown; value?: unknown }> };

function payloadRun(row: ActivityRow): string | null {
  const run = (row.payload as Payload | null)?.run;
  return typeof run === 'string' && run.length > 0 ? run : null;
}

function verdictIdOf(row: ActivityRow): string | null {
  if (row.action !== VERDICT_RECORD) return null;
  const fields = (row.payload as Payload | null)?.fields;
  const id = Array.isArray(fields) ? fields.find((f) => f?.key === 'verdict-id')?.value : null;
  return typeof id === 'string' && UUID.test(id) ? id : null;
}

async function verdictRunsOf(ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = (await db.execute(sql`
    SELECT v.id, COALESCE(rr.metadata->>'boxRunId', v.run_session_id::text) AS run
      FROM criterion_verdicts v
      LEFT JOIN agent_sessions rs ON rs.id = v.run_session_id
      LEFT JOIN pipeline_runs rr ON rr.id = rs.pipeline_run_id
     WHERE v.id = ANY(${uuidArray(ids)})
  `)) as unknown as Array<{ id: string; run: string | null }>;
  return new Map(rows.flatMap((r) => (r.run ? [[r.id, r.run] as const] : [])));
}

/** Each row with `run`: the run that made the write where its record holds one, else null. */
export async function attachRuns<R extends ActivityRow>(
  rows: readonly R[],
): Promise<Array<R & { run: string | null }>> {
  const asked = rows.flatMap((r) => {
    const id = payloadRun(r) ? null : verdictIdOf(r);
    return id ? [id] : [];
  });
  const byVerdict = await verdictRunsOf(asked);
  return rows.map((r) => {
    const id = verdictIdOf(r);
    return { ...r, run: payloadRun(r) ?? (id ? (byVerdict.get(id) ?? null) : null) };
  });
}
