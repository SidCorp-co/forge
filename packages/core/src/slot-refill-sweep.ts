// A slot left free beside a waiting queue (REQ-148 BC-2, ISS-2404 c4). Past 10 minutes it is a line of
// the master's owed work (`masters/owed-slot-shortfall.ts`), keyed by when the stretch began, so it
// moves the digest a verdict weighs and the master is prompted on a board whose rows did not change;
// the same stretch never moves it again, and a slot freeing later starts a new one. The wake below
// only brings that verdict sooner. Under `delivery.builders` the count is builder runs against that
// max: a steward job or a judge holds no builder slot (ISS-1662).

import { MASTER_SESSION_KIND } from '@forge/contracts/agent-sessions';
import type { BuilderLimit } from '@forge/contracts/delivery-policy';
import { and, eq, notInArray } from 'drizzle-orm';
import { db } from './db/client.js';
import { agentSessions, terminalAgentSessionStatuses } from './db/schema.js';
import { readAdmissibleForProjects, readSlotStretch, readSubagentSlots } from './devices/index.js';
import { logger } from './lib/logger.js';
import type { SlotShortfallOwed } from './masters/index.js';
import { readBuilderLimit } from './project-config/index.js';
import { wakeMastersForProject } from './ws/index.js';

export const SLOT_REFILL_MINUTES = 10;

export interface SlotReading {
  projectId: string;
  /** Rows a master may dispatch now. */
  queued: number;
  /** Live declared builder runs, or every slot in use where the project sets no builder max. */
  live: number;
  max: number;
  counts: SlotShortfallOwed['counts'];
  /** ISO 8601: since when `live` has stood as it is. */
  since: string;
}

export const slotEmptyBesideQueue = (r: SlotReading): boolean => r.queued > 0 && r.live < r.max;

const minutesOf = (r: SlotReading, now: Date) =>
  Math.floor((now.getTime() - new Date(r.since).getTime()) / 60_000);

export const shortfallDue = (r: SlotReading, now: Date): boolean =>
  slotEmptyBesideQueue(r) && minutesOf(r, now) > SLOT_REFILL_MINUTES;

export function readingOf(args: {
  projectId: string;
  queued: number;
  slots: { held: number; inUse: number };
  limit: BuilderLimit | null;
  stretch: { builders: number; since: string; buildersSince: string };
}): SlotReading {
  const { projectId, queued, slots, limit, stretch } = args;
  if (limit?.max != null) {
    return {
      projectId,
      queued,
      live: stretch.builders,
      max: Math.min(limit.max, slots.held),
      counts: 'builders',
      since: stretch.buildersSince,
    };
  }
  return {
    projectId,
    queued,
    live: slots.inUse,
    max: slots.held,
    counts: 'slots',
    since: stretch.since,
  };
}

async function readingFor(
  deviceId: string,
  projectId: string,
  queued: number,
): Promise<SlotReading | null> {
  const slots = await readSubagentSlots(deviceId, projectId);
  if (!slots) return null;
  const [limit, stretch] = await Promise.all([
    readBuilderLimit(projectId),
    readSlotStretch(deviceId, projectId),
  ]);
  return readingOf({ projectId, queued, slots, limit, stretch });
}

/** The line a master is owed while a slot stands free beside its queue past 10 minutes, or none. */
export async function slotShortfallOf(
  deviceId: string,
  projectId: string,
  now: Date = new Date(),
): Promise<SlotShortfallOwed[]> {
  const { totals } = await readAdmissibleForProjects([projectId], 1);
  const queued = totals.get(projectId) ?? 0;
  if (queued === 0) return [];
  const r = await readingFor(deviceId, projectId, queued);
  if (!r || !shortfallDue(r, now)) return [];
  const { live, max, counts, since } = r;
  return [{ live, max, queued, counts, since, minutes: minutesOf(r, now) }];
}

const stretchOf = (r: SlotReading) => `${r.projectId}|${r.since}`;

/** The due stretches no box has heard a wake for; `woken` forgets every stretch that ended. */
export function shortfallsDue(
  readings: readonly SlotReading[],
  woken: Set<string>,
  now: Date,
): SlotReading[] {
  const due = readings.filter((r) => shortfallDue(r, now));
  const standing = new Set(due.map(stretchOf));
  for (const key of [...woken]) if (!standing.has(key)) woken.delete(key);
  return due.filter((r) => !woken.has(stretchOf(r)));
}

const woken = new Set<string>();

export function forgetShortfalls(): void {
  woken.clear();
}

async function masterBoxes(): Promise<Array<{ projectId: string; deviceId: string }>> {
  const rows = await db
    .selectDistinctOn([agentSessions.projectId], {
      projectId: agentSessions.projectId,
      deviceId: agentSessions.deviceId,
    })
    .from(agentSessions)
    .where(
      and(
        eq(agentSessions.kind, MASTER_SESSION_KIND),
        notInArray(agentSessions.status, [...terminalAgentSessionStatuses]),
      ),
    );
  return rows.flatMap((r) =>
    r.projectId && r.deviceId ? [{ projectId: r.projectId, deviceId: r.deviceId }] : [],
  );
}

export async function readSlotShortfalls(): Promise<SlotReading[]> {
  const boxes = await masterBoxes();
  if (boxes.length === 0) return [];
  const { totals } = await readAdmissibleForProjects(
    boxes.map((b) => b.projectId),
    1,
  );
  const out: SlotReading[] = [];
  for (const b of boxes) {
    const queued = totals.get(b.projectId) ?? 0;
    if (queued === 0) continue;
    const r = await readingFor(b.deviceId, b.projectId, queued);
    if (r) out.push(r);
  }
  return out;
}

export async function sweepSlotRefill(
  now: Date = new Date(),
  read: () => Promise<SlotReading[]> = readSlotShortfalls,
  wake: (projectId: string) => Promise<{ delivered: number }> = (projectId) =>
    wakeMastersForProject({ projectId, issueId: null, status: 'open' }),
): Promise<{ woken: number }> {
  let count = 0;
  for (const r of shortfallsDue(await read(), woken, now)) {
    try {
      if ((await wake(r.projectId)).delivered > 0) {
        woken.add(stretchOf(r));
        count += 1;
      }
    } catch (err) {
      logger.error({ err, projectId: r.projectId }, 'slot-refill-sweep: a wake failed');
    }
  }
  return { woken: count };
}
