import { sql } from 'drizzle-orm';
import { db } from '../../src/db/client.js';

/** The box worked out again, as core's timer does it, after a row a test wrote by hand. */
export async function workOut(deviceId: string): Promise<void> {
  const { refreshBoxSlots } = await import('../../src/devices/run-slots-work.js');
  await refreshBoxSlots(deviceId);
}

export async function boxesSettled(): Promise<void> {
  const { boxSlotsSettled } = await import('../../src/devices/run-slots-work.js');
  await boxSlotsSettled();
}

export async function sizeBox(deviceId: string, maxSubagents: number): Promise<void> {
  await db.execute(sql`UPDATE devices SET max_subagents = ${maxSubagents} WHERE id = ${deviceId}`);
  await workOut(deviceId);
}
