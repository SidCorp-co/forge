// The ONE place a slot count is computed: `scripts/check-run-slots.mjs` refuses one anywhere else.
// Every project with work holds 1 slot always; the rest go round-robin to those that can use more, urgent first.
// The lend runs beside the count, never inside it: one lent run per project, never past LENT_RUN_CEILING, only while the box's health has room.

import type { BoxCost, BoxHealthReport } from '@forge/contracts/box-wire';
import type { BoxMode, BoxQueuePlace } from '@forge/contracts/boxes';
import { BUILDER_LIMIT_SETTING, type BuilderLimit } from '@forge/contracts/delivery-policy';

export interface SlotDemand {
  projectId: string;
  wants: number;
  urgent: boolean;
  boxes?: readonly BoxAsk[];
}

export interface BoxAsk {
  boxId: string;
  mode: BoxMode;
  cost: BoxCost;
}

export interface BoxRoom {
  health: BoxHealthReport | { unmeasured: string };
  committed: BoxCost;
  held: ReadonlyMap<string, number>;
  warmWanted: readonly { mode: BoxMode; cost: BoxCost }[];
}

export interface BoxPlan {
  start: string[];
  warm: BoxMode[];
  wait: Map<string, BoxQueuePlace>;
}

export type SlotAnswer = Map<string, number> & { boxes: BoxPlan };

export const URGENT_PRIORITIES: ReadonlySet<string> = new Set(['critical', 'high']);

export const LENT_RUN_CEILING = 5;

export interface LendAsk {
  slots: number;
  inUse: number;
  issues: readonly { key: string; priority: string | null }[];
  room: LendRoom;
}

export interface LendRoom {
  has: boolean;
  why: string;
}

export interface Lend {
  lent: boolean;
  why: string;
}

function wholeCount(n: number, what: string): void {
  if (!Number.isInteger(n) || n < 0) {
    throw new RangeError(`slotsFor: ${what} must be a whole number of at least 0, got ${n}`);
  }
}

export function slotsFor(
  projects: readonly SlotDemand[],
  capacity: number,
  room?: BoxRoom,
): SlotAnswer {
  wholeCount(capacity, 'capacity');
  const slots = new Map<string, number>();
  for (const p of projects) {
    wholeCount(p.wants, `wants of ${p.projectId}`);
    if (slots.has(p.projectId)) throw new RangeError(`slotsFor: ${p.projectId} is listed twice`);
    slots.set(p.projectId, p.wants > 0 ? 1 : 0);
  }
  const withWork = projects.filter((p) => p.wants > 0);
  let free = Math.max(capacity, withWork.length) - withWork.length;
  const byId = (a: SlotDemand, b: SlotDemand) => (a.projectId < b.projectId ? -1 : 1);
  for (const tier of [withWork.filter((p) => p.urgent), withWork.filter((p) => !p.urgent)]) {
    const order = [...tier].sort(byId);
    let gave = true;
    while (free > 0 && gave) {
      gave = false;
      for (const p of order) {
        const held = slots.get(p.projectId) ?? 0;
        if (free === 0 || held >= p.wants) continue;
        slots.set(p.projectId, held + 1);
        free -= 1;
        gave = true;
      }
    }
  }
  const boxes = room ? placeBoxes(projects, room) : { start: [], warm: [], wait: new Map() };
  return Object.assign(slots, { boxes });
}

export function wantsOf(a: {
  runs: number;
  readyBuilders: number;
  readySteward: number;
  builderRuns: number;
  builderMax: number | null;
}): number {
  const room = a.builderMax === null ? a.readyBuilders : Math.max(0, a.builderMax - a.builderRuns);
  return a.runs + Math.min(a.readyBuilders, room) + a.readySteward;
}

export interface ShareNow {
  projectId: string;
  slots: number;
  inUse: number;
  wants: number;
  urgent: boolean;
  owed: boolean;
}

// Free capacity is counted from open runs, never from shares; capacity a waiting owner is entitled to is held out of the lend.
export function lendIdleSlots(shares: readonly ShareNow[], capacity: number): Map<string, number> {
  wholeCount(capacity, 'capacity');
  const lent = new Map<string, number>(shares.map((s) => [s.projectId, 0]));
  const open = shares.reduce((n, s) => n + s.inUse, 0);
  const reserved = shares.reduce((n, s) => n + (s.owed ? Math.max(0, s.slots - s.inUse) : 0), 0);
  let free = capacity - open - reserved;
  const byId = (a: ShareNow, b: ShareNow) => (a.projectId < b.projectId ? -1 : 1);
  const hungry = (s: ShareNow) => s.wants > s.slots + (lent.get(s.projectId) ?? 0);
  for (const tier of [shares.filter((s) => s.urgent), shares.filter((s) => !s.urgent)]) {
    const order = tier.filter((s) => s.inUse >= s.slots).sort(byId);
    let gave = true;
    while (free > 0 && gave) {
      gave = false;
      for (const s of order) {
        if (free === 0 || !hungry(s)) continue;
        lent.set(s.projectId, (lent.get(s.projectId) ?? 0) + 1);
        free -= 1;
        gave = true;
      }
    }
  }
  return lent;
}

export type ProjectNow = Omit<ShareNow, 'slots'>;

export interface SlotsHeld {
  share: number;
  lent: number;
}

export function allotSlots(
  projects: readonly ProjectNow[],
  capacity: number,
): Map<string, SlotsHeld> {
  const shares = slotsFor(projects, capacity);
  const lent = lendIdleSlots(
    projects.map((p) => ({ ...p, slots: shares.get(p.projectId) ?? 0 })),
    capacity,
  );
  return new Map(
    projects.map(({ projectId: id }) => [
      id,
      { share: shares.get(id) ?? 0, lent: lent.get(id) ?? 0 },
    ]),
  );
}

export function ceilingOf(
  projects: readonly ProjectNow[],
  capacity: number,
  projectId: string,
): SlotsHeld {
  const asking = projects.map((p) =>
    p.projectId === projectId ? { ...p, wants: p.inUse + capacity + projects.length } : p,
  );
  return allotSlots(asking, capacity).get(projectId) ?? { share: 0, lent: 0 };
}

const gb = (mb: number) => `${(mb / 1024).toFixed(1)} GB`;

const cpuOver = (h: BoxHealthReport): string | null =>
  h.cpu.pressureSomeAvg10 > h.cpu.ceiling
    ? `CPU pressure is ${h.cpu.pressureSomeAvg10}% (PSI some avg10), over the ${h.cpu.ceiling}% ceiling`
    : null;

export function roomToLend(h: BoxHealthReport | { unmeasured: string }): LendRoom {
  if ('unmeasured' in h) return { has: false, why: h.unmeasured };
  const full =
    cpuOver(h) ??
    (h.memory.availableMb <= h.memory.reserveMb
      ? `available memory ${gb(h.memory.availableMb)} is within the ${gb(h.memory.reserveMb)} reserve`
      : h.disk.freeMb <= h.disk.reserveMb
        ? `free disk ${gb(h.disk.freeMb)} is within the ${gb(h.disk.reserveMb)} reserve`
        : null);
  if (full !== null) return { has: false, why: full };
  return {
    has: true,
    why: `the box has room (CPU pressure ${h.cpu.pressureSomeAvg10}% of a ${h.cpu.ceiling}% ceiling)`,
  };
}

export function lendFor(ask: LendAsk): Lend {
  wholeCount(ask.slots, 'slots');
  wholeCount(ask.inUse, 'inUse');
  const urgent = ask.issues.filter((i) => URGENT_PRIORITIES.has(i.priority ?? ''));
  if (urgent.length === 0) {
    return {
      lent: false,
      why: 'no run is lent past them: none of the declared issues is critical or high',
    };
  }
  if (ask.inUse > ask.slots) {
    return { lent: false, why: 'no run is lent past them: the project already runs past them' };
  }
  if (ask.inUse >= LENT_RUN_CEILING) {
    return {
      lent: false,
      why: `no run is lent past them: ${ask.inUse} run(s) in use, and ${LENT_RUN_CEILING} is the most urgent work takes`,
    };
  }
  if (!ask.room.has) return { lent: false, why: `no run is lent past them: ${ask.room.why}` };
  const named = urgent.map((i) => `${i.key} (${i.priority})`).join(', ');
  return {
    lent: true,
    why: `lent one run past the project's ${ask.slots} slot(s) for ${named}: ${ask.room.why}`,
  };
}

export function builderLimitRefusal(
  limit: BuilderLimit,
  ask: { runs: number; issues: readonly { key: string; priority: string | null }[] },
): string | null {
  if (limit.max !== null && ask.runs >= limit.max) {
    return `${BUILDER_LIMIT_SETTING}.max on the project document caps it at ${limit.max} builder run(s) and ${ask.runs} are in use, with no idle slot or urgent run lent past it; remove or raise ${BUILDER_LIMIT_SETTING}.max to lift it`;
  }
  if (limit.urgentOnly && !ask.issues.some((i) => URGENT_PRIORITIES.has(i.priority ?? ''))) {
    const named = ask.issues.map((i) => `${i.key} (${i.priority ?? 'none'})`).join(', ');
    return `${BUILDER_LIMIT_SETTING}.urgentOnly on the project document admits only a critical or high issue as a builder declaration, and this one names ${named || 'no issue'}; set ${BUILDER_LIMIT_SETTING}.urgentOnly to false or remove it to lift it`;
  }
  return null;
}

function noRoom(room: BoxRoom, used: BoxCost, mode: BoxMode, cost: BoxCost): string | null {
  const h = room.health;
  if ('unmeasured' in h) return h.unmeasured;
  const cpu = cpuOver(h);
  if (cpu !== null) return cpu;
  const memory = h.memory.availableMb - h.memory.reserveMb - used.memoryMb;
  if (cost.memoryMb > memory) {
    return `available memory ${gb(h.memory.availableMb)} less the ${gb(h.memory.reserveMb)} reserve and ${gb(used.memoryMb)} for boxes starting leaves ${gb(Math.max(0, memory))}; a ${mode} box costs ${gb(cost.memoryMb)}`;
  }
  const disk = h.disk.freeMb - h.disk.reserveMb - used.diskMb;
  if (cost.diskMb > disk) {
    return `free disk ${gb(h.disk.freeMb)} less the ${gb(h.disk.reserveMb)} reserve and ${gb(used.diskMb)} for boxes starting leaves ${gb(Math.max(0, disk))}; a ${mode} box costs ${gb(cost.diskMb)}`;
  }
  return null;
}

function serveOrder(projects: readonly SlotDemand[], room: BoxRoom): BoxAsk[] {
  const queues = projects
    .filter((p) => (p.boxes?.length ?? 0) > 0)
    .map((p) => ({ p, next: 0, held: room.held.get(p.projectId) ?? 0 }));
  const order: BoxAsk[] = [];
  for (;;) {
    const open = queues.filter((q) => q.next < (q.p.boxes?.length ?? 0));
    if (open.length === 0) return order;
    open.sort(
      (a, b) =>
        a.held - b.held ||
        Number(b.p.urgent) - Number(a.p.urgent) ||
        (a.p.projectId < b.p.projectId ? -1 : 1),
    );
    const q = open[0] as (typeof open)[number];
    order.push((q.p.boxes as readonly BoxAsk[])[q.next] as BoxAsk);
    q.next += 1;
    q.held += 1;
  }
}

function placeBoxes(projects: readonly SlotDemand[], room: BoxRoom): BoxPlan {
  const used = { ...room.committed };
  const take = (cost: BoxCost) => {
    used.memoryMb += cost.memoryMb;
    used.diskMb += cost.diskMb;
    used.cpuCores += cost.cpuCores;
  };
  const plan: BoxPlan = { start: [], warm: [], wait: new Map() };
  for (const ask of serveOrder(projects, room)) {
    const why = noRoom(room, used, ask.mode, ask.cost);
    if (why === null) {
      plan.start.push(ask.boxId);
      take(ask.cost);
    } else plan.wait.set(ask.boxId, { position: plan.wait.size + 1, reason: why });
  }
  // A warm box never takes room a waiting request could have had.
  for (const w of plan.wait.size > 0 ? [] : room.warmWanted) {
    if (noRoom(room, used, w.mode, w.cost) !== null) continue;
    plan.warm.push(w.mode);
    take(w.cost);
  }
  return plan;
}
