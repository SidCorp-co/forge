// The count of asks for a resource Forge already held, per project, day and kind (ISS-1693). One upsert
// per counted check, one read for the days; no word of the ask is kept.

import type { CapabilityHeldAskDay, CapabilityKind } from '@forge/contracts/capability-check';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { capabilityHeldAsks } from '../db/schema.js';

const dayOf = (at: Date) => at.toISOString().slice(0, 10);

/** Counts one ask of `kind` for `projectId` today, and returns without any caller waiting on more. */
export async function countHeldAsk(
  projectId: string,
  kind: CapabilityKind,
  at: Date = new Date(),
): Promise<void> {
  await db
    .insert(capabilityHeldAsks)
    .values({ projectId, day: dayOf(at), kind, asks: 1 })
    .onConflictDoUpdate({
      target: [capabilityHeldAsks.projectId, capabilityHeldAsks.day, capabilityHeldAsks.kind],
      set: { asks: sql`${capabilityHeldAsks.asks} + 1`, updatedAt: at },
    });
}

/** The last `days` days with an ask, newest first. */
export async function readHeldAsks(
  projectId: string,
  days: number,
  now: Date = new Date(),
): Promise<CapabilityHeldAskDay[]> {
  const since = dayOf(new Date(now.getTime() - (days - 1) * 86_400_000));
  const rows = await db
    .select({
      day: capabilityHeldAsks.day,
      kind: capabilityHeldAsks.kind,
      asks: capabilityHeldAsks.asks,
    })
    .from(capabilityHeldAsks)
    .where(and(eq(capabilityHeldAsks.projectId, projectId), gte(capabilityHeldAsks.day, since)))
    .orderBy(desc(capabilityHeldAsks.day), capabilityHeldAsks.kind);
  const byDay = new Map<string, CapabilityHeldAskDay>();
  for (const r of rows) {
    const day = byDay.get(r.day) ?? { day: r.day, total: 0, byKind: {} };
    day.total += r.asks;
    day.byKind[r.kind] = r.asks;
    byDay.set(r.day, day);
  }
  return [...byDay.values()];
}
