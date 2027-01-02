// The slots of one box as they were last worked out (`run-slots-work.ts`, ISS-1994): the row a request reads.

import { eq, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { devices } from '../db/schema.js';
import { boxSlots } from '../db/schema-box-slots.js';
import type { LendRoom, SlotsHeld } from './run-slots.js';

export interface ProjectSlots {
  projectId: string;
  /** The project's slug, and its live runs and steward or gate jobs apart; absent on a row worked out before ISS-2284 c31. */
  name?: string;
  runs?: number;
  jobs?: number;
  wants: number;
  slots: number;
  lent: number;
  inUse: number;
  waiting: number;
  urgent: boolean;
  ceiling: SlotsHeld;
}

export interface BoxSlots {
  capacity: number | null;
  projects: ProjectSlots[];
  room: LendRoom;
}

export type KeptBoxSlots = BoxSlots & { workedOutAt: Date };

export async function keptBoxSlots(
  deviceId: string,
  executor: Pick<Tx, 'select'> = db,
): Promise<KeptBoxSlots | null> {
  const [row] = await executor
    .select({ answer: boxSlots.answer, workedOutAt: boxSlots.workedOutAt })
    .from(boxSlots)
    .where(eq(boxSlots.deviceId, deviceId))
    .limit(1);
  return row ? { ...(row.answer as BoxSlots), workedOutAt: row.workedOutAt } : null;
}

export async function keepBoxSlots(deviceId: string, answer: BoxSlots, at: Date): Promise<void> {
  await db
    .insert(boxSlots)
    .select(
      db
        .select({
          deviceId: devices.id,
          answer: sql`${JSON.stringify(answer)}::jsonb`.as('answer'),
          workedOutAt: sql`${at.toISOString()}::timestamptz`.as('worked_out_at'),
        })
        .from(devices)
        .where(eq(devices.id, deviceId)),
    )
    .onConflictDoUpdate({
      target: boxSlots.deviceId,
      set: { answer: sql`excluded.answer`, workedOutAt: sql`excluded.worked_out_at` },
      setWhere: sql`${boxSlots.workedOutAt} <= excluded.worked_out_at`,
    });
}
