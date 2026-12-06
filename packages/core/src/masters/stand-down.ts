// The owner's stand-down of a project's master, as the box ledger holds it (ISS-1639, REQ-122
// criterion 4). The box reports who, why and how long ago with every verdict it asks for; core keeps
// the latest so a replacement asked of a stood-down project is refused naming it, the stall reader
// says `stood_down` where it would have said the driver is gone, and nothing is queued behind it.

import type { MasterFacts } from '@forge/contracts/master-verdict';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';

const rowsOf = <T>(r: unknown) => [...(r as Iterable<T>)];

/** Who a stand-down is held to be by, where the box that reported it could not say. */
export const UNNAMED = 'somebody';

export interface StandDown {
  by: string;
  at: string;
  why: string | null;
}

/**
 * Keep what a verdict's facts say about the stand-down. `stood_down` with its record sets the row;
 * `proceed` ends the one this box set (another box's stand-down stands); `unreadable` says nothing,
 * so what is held is left as it is rather than ended on a read that failed.
 */
export async function recordStandDown(args: {
  deviceId: string;
  projectId: string;
  standing: MasterFacts['standing'];
  standDown: MasterFacts['standDown'];
  now?: Date;
}): Promise<void> {
  const now = args.now ?? new Date();
  if (args.standing === 'stood_down' && args.standDown) {
    const at = new Date(now.getTime() - args.standDown.agoSeconds * 1000).toISOString();
    await db.execute(sql`
      INSERT INTO master_stand_downs (project_id, device_id, stood_down_by, stood_down_at, why, seen_at)
      VALUES (${args.projectId}, ${args.deviceId}, ${args.standDown.by}, ${at}::timestamptz,
              ${args.standDown.why}, ${now.toISOString()}::timestamptz)
      ON CONFLICT (project_id) DO UPDATE
        SET device_id = EXCLUDED.device_id, stood_down_by = EXCLUDED.stood_down_by,
            stood_down_at = EXCLUDED.stood_down_at, why = EXCLUDED.why, seen_at = EXCLUDED.seen_at`);
    return;
  }
  if (args.standing === 'stood_down') {
    // a box that predates the record says only that the project is stood down: it is held as stood
    // down by somebody it cannot name, since when it was first read, and the first read stands
    await db.execute(sql`
      INSERT INTO master_stand_downs (project_id, device_id, stood_down_by, stood_down_at, why, seen_at)
      VALUES (${args.projectId}, ${args.deviceId}, ${UNNAMED}, ${now.toISOString()}::timestamptz, NULL,
              ${now.toISOString()}::timestamptz)
      ON CONFLICT (project_id) DO UPDATE SET seen_at = EXCLUDED.seen_at`);
    return;
  }
  if (args.standing === 'proceed') {
    await db.execute(sql`
      DELETE FROM master_stand_downs
       WHERE project_id = ${args.projectId}
         AND (device_id = ${args.deviceId} OR device_id IS NULL)`);
  }
}

/** The project's stand-down, or null where its owner has not stood its master down. */
export async function readStandDown(projectId: string): Promise<StandDown | null> {
  const [row] = rowsOf<{ by: string; at: string | Date; why: string | null }>(
    await db.execute(sql`
      SELECT stood_down_by AS by, stood_down_at AS at, why FROM master_stand_downs
       WHERE project_id = ${projectId}`),
  );
  return row ? { by: row.by, at: new Date(row.at).toISOString(), why: row.why } : null;
}

/** The sentence a replacement is refused with: who stood it down, when, why, and the way back. */
export function standDownSaid(down: StandDown): string {
  return `stood down by ${down.by} at ${down.at}: ${down.why ?? 'no reason was recorded'}; stand-up is the way back`;
}

/** The owner's stand-down, reported by the runner the moment it was recorded on the box. */
export async function reportStandDown(args: {
  deviceId: string;
  projectId: string;
  by: string;
  why: string;
}): Promise<void> {
  const now = new Date();
  await recordStandDown({
    deviceId: args.deviceId,
    projectId: args.projectId,
    standing: 'stood_down',
    standDown: { by: args.by, why: args.why, agoSeconds: 0 },
    now,
  });
}

/** The owner's stand-up: this box's stand-down ends, another box's stands. */
export async function reportStandUp(args: { deviceId: string; projectId: string }): Promise<void> {
  await recordStandDown({
    deviceId: args.deviceId,
    projectId: args.projectId,
    standing: 'proceed',
    standDown: undefined,
  });
}
