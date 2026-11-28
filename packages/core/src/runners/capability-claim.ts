import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { requiredDeviceWords, requiredOfJobSql, runnerMeetsSql } from './capabilities.js';

/**
 * The same question as the pool read, at claim time for one job and one device: a box that does
 * not offer what the job declares, or is bound only for work that declares something and the job
 * declares nothing, is told no by name. A job or binding that is not there is NOT a verdict:
 * `prepareJobForMaster` owns `not_found` and `runner_unbound`.
 */
export async function capabilityRefusalFor(args: {
  jobId: string;
  deviceId: string;
}): Promise<string | null> {
  const rows = (await db.execute(sql`
    SELECT ${runnerMeetsSql('r', requiredOfJobSql('j'))} AS meets,
           ${requiredOfJobSql('j')} AS required,
           COALESCE(r.capabilities, '{}'::jsonb) @> '{"exclusive": true}'::jsonb AS exclusive
    FROM jobs j
    JOIN runners r ON r.project_id = j.project_id AND r.device_id = ${args.deviceId}
    WHERE j.id = ${args.jobId}
    LIMIT 1
  `)) as unknown as Array<{
    meets: boolean;
    required: Record<string, unknown>;
    exclusive: boolean;
  }>;
  const row = rows[0];
  if (!row || row.meets) return null;
  const declared = Object.keys(row.required).length > 0;
  return declared
    ? `job ${args.jobId} needs ${requiredDeviceWords(row.required)}, which this box is not`
    : `job ${args.jobId} declares no platform or tooling it needs, and this box is bound only for work that does (capabilities.exclusive); take it on another box`;
}
