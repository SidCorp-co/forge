// The machine hold (REQ-137 BC-8, ISS-1995): one row per runner box naming the project that holds it,
// why, and until when. It is read, never enforced: another project's run reads it before it uses the
// box (policy, `VISION: kernel-hard-policy-soft`), and a hold whose end time has passed reads as free.

import { and, eq, lte } from 'drizzle-orm';
import { db } from '../db/client.js';
import { machineHolds } from '../db/schema-machine-holds.js';
import { projects } from '../db/schema-projects.js';

export type MachineHold = {
  deviceId: string;
  holder: { projectId: string; slug: string; name: string };
  reason: string;
  until: string;
  placedAt: string;
};

export class MachineHoldHeld extends Error {
  constructor(readonly hold: MachineHold) {
    super(
      `machine held by project ${hold.holder.slug} until ${hold.until}: ${hold.reason}; only that project releases it, or it frees itself at its end time`,
    );
  }
}

/** True while the hold's end time is still ahead of `now`; a hold whose end time is `now` is already free. */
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

/** The live hold on a box, or null. An expired row is freed here, the read that finds it. */
export async function readMachineHold(deviceId: string, now = new Date()): Promise<MachineHold | null> {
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

/** Place (or renew, for the holder itself) a hold; another project's live hold refuses by name. */
export async function placeMachineHold(
  input: { deviceId: string; projectId: string; reason: string; until: Date },
  now = new Date(),
): Promise<MachineHold> {
  const held = await readMachineHold(input.deviceId, now);
  if (held && held.holder.projectId !== input.projectId) throw new MachineHoldHeld(held);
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
      set: { holderProjectId: input.projectId, reason: input.reason, until: input.until, placedAt: now },
    });
  const placed = await readMachineHold(input.deviceId, now);
  if (!placed) throw new Error('machine hold placed with an end time that has already passed');
  return placed;
}

/** Release a hold the project itself holds; another project's live hold refuses by name. */
export async function releaseMachineHold(
  deviceId: string,
  projectId: string,
  now = new Date(),
): Promise<boolean> {
  const held = await readMachineHold(deviceId, now);
  if (!held) return false;
  if (held.holder.projectId !== projectId) throw new MachineHoldHeld(held);
  await db.delete(machineHolds).where(eq(machineHolds.deviceId, deviceId));
  return true;
}

/** The live holds on every box a project runs on: what a run reads before it uses the machine. */
export async function readProjectMachineHolds(
  deviceIds: string[],
  now = new Date(),
): Promise<MachineHold[]> {
  const holds = await Promise.all(deviceIds.map((id) => readMachineHold(id, now)));
  return holds.filter((h): h is MachineHold => h !== null);
}
