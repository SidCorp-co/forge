/**
 * The owed line a project's master would be shown now, read without the verdict call (ISS-1421). The
 * box's `POST /me/master-session/verdict` is the only other place this line is composed, and it records
 * state on the master as it answers, so a judge (which may write nothing to prove a criterion) could
 * not see what a master owes: an owner's message a room left without a turn (ISS-1417) among it. This
 * read is the same composer, kept as the verdict keeps it (`owed-cache.ts:readOwedKept`, ISS-2304 r13), for the box
 * the verdict would be asked by, and writes nothing: it records no digest either (`service.ts:judgeMaster` does).
 */

import type { DeviceRefusalCode } from '@forge/contracts/devices';
import type { MasterOwedRead } from '@forge/contracts/master-standing';
import type { MasterWork } from '@forge/contracts/master-verdict';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { stopStatementsOn } from '../db/query-timing.js';
import { readWithheldIssues } from '../devices/index.js';
import { refuser } from '../lib/refusal.js';
import { runnerTakesUndeclaredWorkSql } from '../runners/index.js';
import { liveMaster } from './live-master.js';
import { readOwedKept } from './owed-cache.js';
import { workOf } from './owed-compose.js';

export const MASTER_OWED_NO_BOX = 'MASTER_OWED_NO_BOX' as const;
const refuseOwedRead = refuser<DeviceRefusalCode>(MASTER_OWED_NO_BOX);

type Box = { id: string; name: string | null };

const withoutNudge = ({ nudge: _, ...work }: MasterWork): Omit<MasterWork, 'nudge'> => work;

/** The project's runner box its runner row last saw: the box a master would be placed on. */
async function runnerBox(projectId: string): Promise<Box | null> {
  const [row] = [
    ...((await db.execute(sql`
      SELECT r.device_id AS id, d.name
        FROM runners r LEFT JOIN devices d ON d.id = r.device_id
       WHERE r.project_id = ${projectId}::uuid
         AND ${runnerTakesUndeclaredWorkSql('r')}
       ORDER BY r.last_seen_at DESC NULLS LAST, r.created_at DESC
       LIMIT 1`)) as unknown as Iterable<Box>),
  ];
  return row ?? null;
}

/**
 * What the project's master is owed now: read for its live master's box, else for the runner box a
 * master would be placed on, since the admissible line and the run slots are read per box. A project
 */
export async function readMasterOwedNow(
  projectId: string,
  signal?: AbortSignal,
): Promise<Omit<MasterOwedRead, 'observed'>> {
  stopStatementsOn(signal);
  const master = await liveMaster(projectId);
  signal?.throwIfAborted();
  const box: Box | null = master?.device_id
    ? { id: master.device_id, name: master.device_name }
    : await runnerBox(projectId);
  if (!box) {
    throw refuseOwedRead(
      MASTER_OWED_NO_BOX,
      `project ${projectId} has no live master and no runner box, so no master is shown an owed line here; bind a box to the project (\`forge-runner bind\`) and read again`,
    );
  }
  signal?.throwIfAborted();
  const owed = await readOwedKept(box.id, projectId, signal);
  const { work, waits, listed } = await workOf(owed.composed, projectId, null, false);
  signal?.throwIfAborted();
  const left = await readWithheldIssues({
    deviceId: box.id,
    projectId,
    listed,
  });
  return {
    generatedAt: new Date().toISOString(),
    composedAt: owed.composedAt.toISOString(),
    projectId,
    device: box,
    sessionId: master?.id ?? null,
    work: withoutNudge(work),
    waits,
    withheld: left.withheld,
    refused: left.refused,
  };
}
