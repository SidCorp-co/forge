// Who a project's next free slot on a box is owed to: a declaration the box queued and still re-sends
// (ISS-1260), or its master's own wait a refused preflight left (ISS-1266).

import {
  RUN_DECLARATION_REFUSAL_METADATA_KEY,
  RUN_SESSION_KIND,
} from '@forge/contracts/agent-sessions';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { freshSlotWait } from './run-slot-wait.js';
import { SESSION_SILENCE_TIMEOUT_S } from './session-silence.js';

async function slotWaiter(deviceId: string, projectId: string): Promise<string | null> {
  const [row] = (await db.execute(sql`
    SELECT r.metadata ->> 'boxRunId' AS box_run_id
      FROM agent_sessions s JOIN pipeline_runs r ON r.id = s.pipeline_run_id
     WHERE s.kind = ${RUN_SESSION_KIND} AND s.status = 'queued'
       AND s.project_id = ${projectId} AND s.device_id = ${deviceId}
       AND r.metadata -> ${RUN_DECLARATION_REFUSAL_METADATA_KEY} ->> 'code' = 'RUN_SLOT_UNAVAILABLE'
       AND COALESCE(s.last_heartbeat_at, s.created_at) >= now() - make_interval(secs => ${SESSION_SILENCE_TIMEOUT_S})
     ORDER BY s.created_at
     LIMIT 1
  `)) as unknown as Array<{ box_run_id: string | null }>;
  return row ? (row.box_run_id ?? 'unnamed') : null;
}

export async function slotOwedTo(deviceId: string, projectId: string): Promise<string | null> {
  const queued = await slotWaiter(deviceId, projectId);
  if (queued) return `a run declaration queued for a slot on this box (run ${queued})`;
  const wait = await freshSlotWait(deviceId, projectId);
  if (!wait) return null;
  const over = [...wait.issueKeys, ...(wait.requirement ? [wait.requirement] : [])].join(', ');
  return `a master refused a slot on this box at ${wait.at}${over ? ` over ${over}` : ''}, waiting for its next declare`;
}
