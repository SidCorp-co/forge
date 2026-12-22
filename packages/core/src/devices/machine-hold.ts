// A hold is read, never enforced: a run reads it before using a box (`VISION: kernel-hard-policy-soft`).
import { and, eq, lte } from 'drizzle-orm';
import { db } from '../db/client.js';
import { runners } from '../db/schema.js';
import { machineHolds } from '../db/schema-machine-holds.js';
import { projects } from '../db/schema-projects.js';
import { refuseDevice } from './refusals.js';

export type MachineHold = {
  deviceId: string;
  holder: { projectId: string; slug: string; name: string };
  reason: string;
  until: string;
  placedAt: string;
};

function heldBy(hold: MachineHold) {
  return refuseDevice(
    'MACHINE_HOLD_HELD',
    `machine held by project ${hold.holder.slug} until ${hold.until}: ${hold.reason}; only that project releases it, or it frees itself at its end time`,
  ).withDetails(hold);
}

export function holdIsLive(until: Date, now: Date): boolean {
  return until.getTime() > now.getTime();
}

async function holdRow(deviceId: string) {
  const [row] = await db
    .select({
      deviceId: machineHolds.deviceId,
      projectId: machineHolds.holderProjectId,
      slug: projects.slug,
      name: projects.name,
      reason: machineHolds.reason,
      until: machineHolds.until,
      placedAt: machineHolds.placedAt,
    })
    .from(machineHolds)
    .innerJoin(projects, eq(projects.id, machineHolds.holderProjectId))
    .where(eq(machineHolds.deviceId, deviceId));
  return row;
}

/** The live hold on a box, or null; an expired row is deleted by the read that finds it. */
export async function readMachineHold(
  deviceId: string,
  now = new Date(),
): Promise<MachineHold | null> {
  const row = await holdRow(deviceId);
  if (!row) return null;
  if (!holdIsLive(row.until, now)) {
    await db
      .delete(machineHolds)
      .where(and(eq(machineHolds.deviceId, deviceId), lte(machineHolds.until, now)));
    return null;
  }
  return {
    deviceId: row.deviceId,
    holder: { projectId: row.projectId, slug: row.slug, name: row.name },
    reason: row.reason,
    until: row.until.toISOString(),
    placedAt: row.placedAt.toISOString(),
  };
}

export async function placeMachineHold(
  input: { deviceId: string; projectId: string; reason: string; until: Date },
  now = new Date(),
): Promise<MachineHold> {
  const held = await readMachineHold(input.deviceId, now);
  if (held && held.holder.projectId !== input.projectId) throw heldBy(held);
  await db
    .insert(machineHolds)
    .values({
      deviceId: input.deviceId,
      holderProjectId: input.projectId,
      reason: input.reason,
      until: input.until,
      placedAt: now,
    })
    .onConflictDoUpdate({
      target: machineHolds.deviceId,
      set: {
        holderProjectId: input.projectId,
        reason: input.reason,
        until: input.until,
        placedAt: now,
      },
    });
  const placed = await readMachineHold(input.deviceId, now);
  if (!placed) throw new Error('machine hold placed with an end time that has already passed');
  return placed;
}

export async function releaseMachineHold(
  deviceId: string,
  projectId: string,
  now = new Date(),
): Promise<boolean> {
  const held = await readMachineHold(deviceId, now);
  if (!held) return false;
  if (held.holder.projectId !== projectId) throw heldBy(held);
  await db.delete(machineHolds).where(eq(machineHolds.deviceId, deviceId));
  return true;
}

export async function readProjectMachineHolds(
  projectId: string,
  now = new Date(),
): Promise<MachineHold[]> {
  const boxes = await db
    .selectDistinct({ deviceId: runners.deviceId })
    .from(runners)
    .where(and(eq(runners.projectId, projectId), eq(runners.type, 'claude-code')));
  const ids = boxes.flatMap((b) => (b.deviceId ? [b.deviceId] : []));
  const holds = await Promise.all(ids.map((id) => readMachineHold(id, now)));
  return holds.filter((h): h is MachineHold => h !== null);
}
