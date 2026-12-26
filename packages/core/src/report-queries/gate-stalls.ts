// gate-stalls: over the last `days` (a week by default), how many times an agent stalled at each
// gate and how long it waited in all (ISS-1779, REQ-127 BC-4). A STALL is one agent credential
// refused by a gate on an act it then repeats: it starts at the first refusal and ends at the first
// later success of the same act by the same credential; one not yet ended counts as open and runs to
// now. A gate is a policy gate of the catalog or a kernel rule (`gate-profiles.ts`), or, for a refusal
// of the release, merge, transition or case door no gate owns, that door's code itself. A gate that
// stalls agents often without catching a real defect is the one to loosen (REQ-127 scope).

import { GATE_CATALOG, KERNEL_RULES } from '@forge/contracts/gate-profiles';
import { wayDoorOf } from '@forge/contracts/refusal-ways';
import { defineReportQuery, type ReportFrame } from '@forge/contracts/report-queries';
import { z } from 'zod';
import { type AuditedAct, actsOfRefusedTokens } from '../credentials/refused-acts.js';
import { checkedFrame, defineAdapter } from './adapter.js';
import { hoursOf, periodPair, type Window } from './flow-fold.js';

/** The longest period, as the audit log keeps its acts. */
export const STALL_DAYS_MAX = 90;

const descriptor = defineReportQuery({
  id: 'gate-stalls',
  version: 1,
  title: 'Gate stalls',
  params: z.object({ days: z.number().int().min(1).max(STALL_DAYS_MAX).default(7) }),
  output: [
    { name: 'gate', type: 'string', label: 'Gate' },
    { name: 'stalls', type: 'number', unit: 'stalls', label: 'Stalls' },
    { name: 'open', type: 'number', unit: 'stalls', label: 'Still waiting' },
    { name: 'refusals', type: 'number', unit: 'refusals', label: 'Refusals' },
    { name: 'waitHours', type: 'number', unit: 'h', label: 'Total wait' },
    { name: 'longestHours', type: 'number', unit: 'h', label: 'Longest wait' },
  ],
  permission: 'project.read',
  egress: 'product',
  surfaces: ['rest', 'chat', 'cli'],
});

/** The gate a refusal code belongs to, else its door's code; null for a code of neither. */
export function gateOfCode(code: string): string | null {
  const gate = GATE_CATALOG.find((g) => (g.codes as readonly string[]).includes(code));
  if (gate) return gate.id;
  const kernel = KERNEL_RULES.find((r) => (r.codes as readonly string[]).includes(code));
  if (kernel) return kernel.id;
  const door = wayDoorOf(code);
  return door === null ? null : `${door}: ${code}`;
}

export interface GateStall {
  gate: string;
  startedAt: Date;
  endedAt: Date | null;
  refusals: number;
}

/**
 * The stalls the acts hold, pure over them (oldest first). Acts are folded per token; a refusal opens
 * a stall on its (act, gate) or adds to the one open, and the first later ok of the same act by the
 * same token ends every stall open on that act.
 */
export function foldStalls(acts: readonly AuditedAct[]): GateStall[] {
  const stalls: GateStall[] = [];
  const open = new Map<string, GateStall>();
  for (const a of acts) {
    const act = `${a.tokenId}\u0000${a.tool}\u0000${a.action ?? ''}`;
    if (a.refusalCode !== null) {
      const gate = gateOfCode(a.refusalCode);
      if (gate === null) continue;
      const key = `${act}\u0000${gate}`;
      const held = open.get(key);
      if (held) held.refusals += 1;
      else {
        const stall = { gate, startedAt: a.at, endedAt: null, refusals: 1 };
        open.set(key, stall);
        stalls.push(stall);
      }
    } else if (a.resultCode === 'ok') {
      for (const [key, stall] of open) {
        if (key.startsWith(`${act}\u0000`)) {
          stall.endedAt = a.at;
          open.delete(key);
        }
      }
    }
  }
  return stalls;
}

export interface GateStallRow {
  gate: string;
  stalls: number;
  open: number;
  refusals: number;
  waitMs: number;
  longestMs: number;
}

/** Stalls that began inside the window, per gate, a gate with none left out; the most waiting first. */
export function gateStallRows(
  stalls: readonly GateStall[],
  window: Window,
  now: Date,
): GateStallRow[] {
  const rows = new Map<string, GateStallRow>();
  for (const s of stalls) {
    if (s.startedAt < window.from || s.startedAt >= window.until) continue;
    const waited = Math.max(0, (s.endedAt ?? now).getTime() - s.startedAt.getTime());
    const row = rows.get(s.gate) ?? {
      gate: s.gate,
      stalls: 0,
      open: 0,
      refusals: 0,
      waitMs: 0,
      longestMs: 0,
    };
    row.stalls += 1;
    row.open += s.endedAt === null ? 1 : 0;
    row.refusals += s.refusals;
    row.waitMs += waited;
    row.longestMs = Math.max(row.longestMs, waited);
    rows.set(s.gate, row);
  }
  return [...rows.values()].sort((a, b) => b.waitMs - a.waitMs || a.gate.localeCompare(b.gate));
}

export function gateStallsFrame(rows: readonly GateStallRow[]): ReportFrame {
  return checkedFrame(descriptor.id, {
    fields: [...descriptor.output],
    rows: rows.map((r) => ({
      gate: r.gate,
      stalls: r.stalls,
      open: r.open,
      refusals: r.refusals,
      waitHours: hoursOf(r.waitMs),
      longestHours: hoursOf(r.longestMs),
    })),
  });
}

export async function gateStallWeek(projectId: string, until: Date): Promise<GateStallRow[]> {
  const { current } = periodPair(7, until);
  const acts = await actsOfRefusedTokens(projectId, current.from);
  return gateStallRows(foldStalls(acts), current, until);
}

export const gateStalls = defineAdapter({
  descriptor,
  reads: ['credentials:actsOfRefusedTokens'],
  async run({ projectId, now }, p) {
    const at = now ?? new Date();
    const { current } = periodPair(p.days, at);
    const acts = await actsOfRefusedTokens(projectId, current.from);
    return gateStallsFrame(gateStallRows(foldStalls(acts), current, at));
  },
});
