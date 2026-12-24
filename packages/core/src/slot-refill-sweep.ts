import { MASTER_SESSION_KIND } from '@forge/contracts/agent-sessions';
import { and, eq, notInArray } from 'drizzle-orm';
import { db } from './db/client.js';
import { agentSessions, terminalAgentSessionStatuses } from './db/schema.js';
import { readAdmissibleForProjects, readSubagentSlots } from './devices/index.js';
import { logger } from './lib/logger.js';
import { wakeMastersForProject } from './ws/index.js';

export const SLOT_REFILL_MINUTES = 10;

export interface SlotReading {
  projectId: string;
  /** Rows a master may dispatch now. */
  queued: number;
  /** Live declared builder runs. */
  live: number;
  max: number;
}

export const slotEmptyBesideQueue = (r: SlotReading): boolean => r.queued > 0 && r.live < r.max;

export interface ShortfallLedger {
  since: Map<string, string>;
  woken: Set<string>;
}

export const newShortfallLedger = (): ShortfallLedger => ({ since: new Map(), woken: new Set() });

export function shortfallsDue(
  readings: readonly SlotReading[],
  ledger: ShortfallLedger,
  now: Date,
): string[] {
  const seen = new Set<string>();
  const due: string[] = [];
  for (const r of readings) {
    if (!slotEmptyBesideQueue(r)) continue;
    seen.add(r.projectId);
    const first = ledger.since.get(r.projectId) ?? now.toISOString();
    ledger.since.set(r.projectId, first);
    const minutes = (now.getTime() - new Date(first).getTime()) / 60_000;
    if (minutes > SLOT_REFILL_MINUTES && !ledger.woken.has(r.projectId)) due.push(r.projectId);
  }
  for (const id of [...ledger.since.keys()]) {
    if (!seen.has(id)) {
      ledger.since.delete(id);
      ledger.woken.delete(id);
    }
  }
  return due;
}

const ledger = newShortfallLedger();

export function forgetShortfalls(): void {
  ledger.since.clear();
  ledger.woken.clear();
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
    const slots = await readSubagentSlots(b.deviceId, b.projectId);
    if (slots) out.push({ projectId: b.projectId, queued, live: slots.inUse, max: slots.held });
  }
  return out;
}

export async function sweepSlotRefill(
  now: Date = new Date(),
  read: () => Promise<SlotReading[]> = readSlotShortfalls,
  wake: (projectId: string) => Promise<{ delivered: number }> = (projectId) =>
    wakeMastersForProject({ projectId, issueId: null, status: 'open' }),
): Promise<{ woken: number }> {
  const due = shortfallsDue(await read(), ledger, now);
  let woken = 0;
  for (const projectId of due) {
    try {
      if ((await wake(projectId)).delivered > 0) {
        ledger.woken.add(projectId);
        woken += 1;
      }
    } catch (err) {
      logger.error({ err, projectId }, 'slot-refill-sweep: a wake failed');
    }
  }
  return { woken };
}
