/**
 * The owed line a project's master would be shown now, read without the verdict call (ISS-1421). The
 * box's `POST /me/master-session/verdict` is the only other place this line is composed, and it records
 * state on the master as it answers, so a judge (which may write nothing to prove a criterion) could
 * not see what a master owes: an owner's message a room left without a turn (ISS-1417) among it. This
 * read is the same composer (`owed.ts:readMasterWork`), for the box the verdict would be asked by, and
 * writes nothing.
 */

import type { DeviceRefusalCode } from '@forge/contracts/devices';
import type { MasterOwedRead, MasterWithheldIssue } from '@forge/contracts/master-standing';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { readWithheldIssues } from '../devices/index.js';
import { refuser } from '../lib/refusal.js';
import { runnerTakesUndeclaredWorkSql } from '../runners/index.js';
import { liveMaster } from './live-master.js';
import { readMasterWork } from './owed.js';
import { holdEnds } from './owed-held.js';

/** How many decision-held issues the read lists by name; the rest are counted in `heldMore`. */
const HELD_LISTED = 50;

export const MASTER_OWED_NO_BOX = 'MASTER_OWED_NO_BOX' as const;
const refuseOwedRead = refuser<DeviceRefusalCode>(MASTER_OWED_NO_BOX);

type Box = { id: string; name: string | null };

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
 * with no box at all is refused by name: no master can be shown anything there.
 */
export async function readMasterOwedNow(projectId: string): Promise<MasterOwedRead> {
  const master = await liveMaster(projectId);
  const box: Box | null = master?.device_id
    ? { id: master.device_id, name: master.device_name }
    : await runnerBox(projectId);
  if (!box) {
    throw refuseOwedRead(
      MASTER_OWED_NO_BOX,
      `project ${projectId} has no live master and no runner box, so no master is shown an owed line here; bind a box to the project (\`forge-runner bind\`) and read again`,
    );
  }
  const { work, waits, passed } = await readMasterWork(box.id, projectId);
  const left = await readWithheldIssues({
    deviceId: box.id,
    projectId,
    listed: passed.listed,
  });
  const byDecision: MasterWithheldIssue[] = passed.heldByDecision.slice(0, HELD_LISTED).map((a) => {
    const hold = passed.holds.get(a.issueId);
    return {
      issueKey: a.issueKey ?? a.issueId,
      priority: a.priority,
      status: a.status,
      code: 'ISSUE_HELD_BY_DECISION',
      detail: hold
        ? `your decision${hold.decision ? ` "${hold.decision}"` : ''} (${hold.why}) holds it ${holdEnds(hold)}; supersede it with a decision that names no date to release it`
        : 'a decision of the master holds it off the line; read its newest decision (`forge-runner api issues/<id>/events`)',
    };
  });
  return {
    generatedAt: new Date().toISOString(),
    projectId,
    device: box,
    sessionId: master?.id ?? null,
    work,
    waits,
    withheld: [...byDecision, ...left.withheld],
    heldMore: Math.max(0, passed.heldByDecision.length - HELD_LISTED),
    refused: left.refused,
  };
}
