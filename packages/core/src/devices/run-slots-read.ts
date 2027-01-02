/**
 * The door a run is opened through (ISS-1245): it holds what one box runs now against the slots
 * `run-slots-work.ts` last worked out for it, and refuses a run its project has no free slot for.
 * It works out no slot and lends none, so an ask costs the same whatever else the box serves (ISS-1994).
 *
 * - the answer: `box-slots.ts:keptBoxSlots`, one row, refused as unknown past `BOX_SLOTS_STALE_MS`;
 * - in use: the box's run sessions that are running or idle, per project, counted now. A queued
 *   declaration holds nothing, so it is not counted.
 *
 * A slot is claimed by `run declare` (this door answers its preflight and its open) and given back
 * by the run's close; no row of its own exists.
 */

import { RUN_LENT_METADATA_KEY } from '@forge/contracts/agent-sessions';
import { BOX_MODES } from '@forge/contracts/boxes';
import type { MasterSubagentSlots } from '@forge/contracts/master-standing';
import { and, eq, inArray } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { memoizedRead } from '../db/read-memo.js';
import { devices, issues } from '../db/schema.js';
import { judgesOnly } from '../issues/index.js';
import { lockXact } from '../lib/advisory-lock.js';
import { canonicalIssueKey } from '../lib/issue-ref.js';
import { isRefusal } from '../lib/refusal.js';
import { costOf, freshBoxHealth, readStoredBoxHealth } from './box-health.js';
import { type BoxSlots, type KeptBoxSlots, keptBoxSlots } from './box-slots.js';
import { devicesPorts } from './ports.js';
import { refuseDevice } from './refusals.js';
import { endSlotWait, recordSlotWait } from './run-slot-wait.js';
import {
  type BoxAsk,
  type BoxPlan,
  builderLimitRefusal,
  type Lend,
  lendFor,
  type SlotDemand,
  slotsFor,
  URGENT_PRIORITIES,
} from './run-slots.js';
import { refreshBoxSlotsLater } from './run-slots-work.js';
import { type RunHolders, runHolders, runsInUse } from './runs-in-use.js';
import { slotsLostToOthers } from './slot-loss.js';
import { slotOwedTo } from './slot-owed.js';

export { URGENT_PRIORITIES };

type Executor = Pick<Tx, 'select' | 'execute'>;

/** An answer older than this is not acted on: the timer writes one every 15 seconds. */
export const BOX_SLOTS_STALE_MS = 2 * 60_000;

const known = (box: KeptBoxSlots): boolean =>
  Date.now() - box.workedOutAt.getTime() <= BOX_SLOTS_STALE_MS;

/**
 * One project's entry in its box's slots, as the master standing serves it. `waiting` is what the rule
 * was asked for less what is in use, so a steward job waiting for a slot reads as a wait like any run's.
 */
export function subagentSlotsOf(box: BoxSlots, projectId: string): MasterSubagentSlots {
  const mine = box.projects.find((p) => p.projectId === projectId);
  const held = mine?.slots ?? 0;
  const inUse = mine?.inUse ?? 0;
  const waiting = Math.max(0, (mine?.wants ?? 0) - inUse);
  return {
    held,
    lent: mine?.lent ?? 0,
    inUse,
    waiting,
    capacity: box.capacity,
    // waiting work with a free slot is a fault of the master, never an idle project (ISS-1552)
    fault:
      waiting > 0 && inUse < held
        ? `${waiting} admissible run(s) wait while ${held - inUse} of its ${held} slot(s) are free: declare them now`
        : null,
    lostToOthers: slotsLostToOthers(box, projectId),
  };
}

/**
 * Where every waiting Forge Box request of this device stands (ISS-1276): the same rule, asked with
 * the device's box room. The projects' urgency is their run demand's; each project's boxes running
 * or opening are its held count; the boxes told to start after the last health measurement are the
 * cost it could not have seen; a mode the device serves with no warm box wants one.
 */
export async function readBoxAllocation(
  deviceId: string,
  opts: { executor?: Executor; now?: Date } = {},
): Promise<BoxPlan> {
  const executor = opts.executor ?? db;
  const now = opts.now ?? new Date();
  const [[device], rows, box] = await Promise.all([
    executor
      .select({ boxHealth: devices.boxHealth, boxHealthAt: devices.boxHealthAt })
      .from(devices)
      .where(eq(devices.id, deviceId))
      .limit(1),
    devicesPorts().boxDemand(executor, deviceId),
    keptBoxSlots(deviceId, executor),
  ]);
  const stored = readStoredBoxHealth(device?.boxHealth, device?.boxHealthAt ?? null);
  const measuredAt = stored?.receivedAt ?? null;
  const committed = { memoryMb: 0, diskMb: 0, cpuCores: 0 };
  const held = new Map<string, number>();
  const asks = new Map<string, BoxAsk[]>();
  const warmHeld = new Set<string>();
  for (const r of [...rows].sort((a, b) => a.askedAt.getTime() - b.askedAt.getTime())) {
    const cost = costOf(stored, r.mode);
    if (r.state === 'waiting') {
      if (r.projectId === null) continue;
      asks.set(r.projectId, [
        ...(asks.get(r.projectId) ?? []),
        { boxId: r.id, mode: r.mode, cost },
      ]);
      continue;
    }
    if (r.projectId === null) warmHeld.add(r.mode);
    else held.set(r.projectId, (held.get(r.projectId) ?? 0) + 1);
    if (r.openedAt !== null && (measuredAt === null || r.openedAt > measuredAt)) {
      committed.memoryMb += cost.memoryMb;
      committed.diskMb += cost.diskMb;
      committed.cpuCores += cost.cpuCores;
    }
  }
  const served = stored?.report.modes.filter((m) => m.serves) ?? [];
  const warmWanted = BOX_MODES.filter(
    (mode) => !warmHeld.has(mode) && served.some((m) => m.mode === mode),
  ).map((mode) => ({ mode, cost: costOf(stored, mode) }));
  // urgency only breaks a tie between projects, so a box whose slots were never worked out has none
  const urgent = new Map((box?.projects ?? []).map((p) => [p.projectId, p.urgent]));
  const demands: SlotDemand[] = [...new Set([...asks.keys(), ...urgent.keys()])].map((id) => ({
    projectId: id,
    wants: box?.projects.find((p) => p.projectId === id)?.wants ?? 0,
    urgent: urgent.get(id) ?? false,
    boxes: asks.get(id) ?? [],
  }));
  const answer = slotsFor(demands, box?.capacity ?? 0, {
    health: freshBoxHealth(stored, now),
    committed,
    held,
    warmWanted,
  });
  return answer.boxes;
}

/** The project's slots on the box, one read per box inside a read request's memo; null where none is known now. */
export async function readSubagentSlots(
  deviceId: string,
  projectId: string,
): Promise<MasterSubagentSlots | null> {
  const box = await memoizedRead(`runSlots:${deviceId}`, () => keptBoxSlots(deviceId));
  return box && known(box) ? subagentSlotsOf(box, projectId) : null;
}

export async function readSlotHolders(
  deviceId: string,
  projectId: string,
): Promise<RunHolders & { jobs: number }> {
  const [runs, steward] = await Promise.all([
    runHolders(db, deviceId, projectId),
    devicesPorts().stewardSlotDemand(db, deviceId),
  ]);
  return { ...runs, jobs: steward.get(projectId)?.live ?? 0 };
}

/**
 * Refusals the project's own builder limit made: no slot is short, so neither a master's wait nor a
 * queued declaration is kept for one, and a steward job yields to nothing (ISS-1662).
 */
export const limitRefusals = new WeakSet<object>();

function notWorkedOut(deviceId: string, projectId: string, box: KeptBoxSlots | null) {
  refreshBoxSlotsLater(deviceId);
  const last = box
    ? `were last worked out at ${box.workedOutAt.toISOString()}`
    : 'were never worked out';
  return refuseDevice(
    'RUN_SLOT_UNAVAILABLE',
    `project ${projectId} runs on this box already, and what more it may run there is not known now: the box's slots ${last}. ` +
      'Core is working them out: declare this run again in a few seconds.',
    '/projectId',
  );
}

function slotRefusal(
  projectId: string,
  box: BoxSlots,
  mine: { slots: number; lent: number; inUse: number },
  lend: Lend | null,
) {
  const withWork = box.projects.filter((p) => p.slots > 0).length;
  const capacity =
    box.capacity === null
      ? 'this box declares no `max_subagents` (`[runner]` in its runner config), so each project with work holds its floor of 1 alone'
      : `the box runs ${box.capacity} subagent(s) at once, and ${withWork} project(s) have work: a slot a project does not use is lent to one with work waiting, and the box's ${box.capacity} is the cap`;
  // a declaration over issues is told whether one more run was lent, and why not (ISS-1420)
  const lent = lend
    ? ` A critical or high issue is lent one run past them while the box has room; ${lend.why}.`
    : '';
  return refuseDevice(
    'RUN_SLOT_UNAVAILABLE',
    `project ${projectId} may run ${mine.slots} subagent(s) on this box (${mine.lent} of them lent from slots other projects leave unused) and ${mine.inUse} are in use, ` +
      `so no run is opened: ${capacity}.${lent} The next free run on the box goes to the project owed one; ` +
      'declare this run again when a run closes (`forge-runner run close`). Nothing running is stopped, and a lent slot is given back only at a free run.',
    '/projectId',
  );
}

/** The declaration's issues by key with their priorities, for the lend (ISS-1420). */
async function declaredIssues(
  executor: Executor,
  projectId: string,
  seqs: readonly number[],
): Promise<{ key: string; priority: string | null }[]> {
  if (seqs.length === 0) return [];
  const rows = await executor
    .select({ seq: issues.issSeq, priority: issues.priority })
    .from(issues)
    .where(and(eq(issues.projectId, projectId), inArray(issues.issSeq, [...seqs])));
  return rows.map((r) => ({ key: canonicalIssueKey(r.seq), priority: r.priority }));
}

/**
 * Refuse a run this project has no free slot for on this box, unless a declaration's critical or high
 * issue is lent one run past its slots (`run-slots.ts:lendFor`); answers why it was lent, or null
 * where a slot was free. Inside an open, `tx` serializes every
 * open on the box, so two declarations racing for the last slot cannot both take it, and the open
 * that takes one ends its master's wait.
 *
 * `yieldToQueued` is for work core starts on its own (the steward's jobs): a slot a master's
 * declaration waits for goes to that declaration, so such work is refused while one waits. A queued
 * row holds no slot, and a tick that only asked whether one is free took it first every time
 * (ISS-1260); a preflight refused for a slot leaves no queued row, only the master's wait (ISS-1266).
 */
export async function refuseRunWithoutSlot(args: {
  deviceId: string;
  projectId: string;
  tx?: Tx;
  yieldToQueued?: boolean;
  /** The issues a master's declaration names: with every slot in use, one critical or high among
   *  them may be lent one run past them (ISS-1420). Work core starts on its own names none. */
  issueSeqs?: readonly number[];
  /** The role the declaration is dispatched as: a judge (`qa`, `reviewer`) is no builder and is never
   *  held by the project's builder limit (ISS-1662). */
  role?: string;
}): Promise<string | null> {
  if (args.yieldToQueued) {
    const owed = await slotOwedTo(args.deviceId, args.projectId);
    if (owed) {
      throw refuseDevice(
        'RUN_SLOT_UNAVAILABLE',
        `project ${args.projectId} has ${owed}, so the next free slot is owed to it: ` +
          'work core starts on its own waits until that run opens, or until its box or master stops asking for it.',
        '/projectId',
      );
    }
  }
  if (args.tx) await lockXact(args.tx, 'runSession', `slots:${args.deviceId}`);
  const executor = args.tx ?? db;
  const { deviceId, projectId } = args;
  const [box, runs, steward, limit] = await Promise.all([
    keptBoxSlots(deviceId, executor),
    runsInUse(executor, deviceId),
    devicesPorts().stewardSlotDemand(executor, deviceId),
    devicesPorts().readBuilderLimit(projectId),
  ]);
  const jobs = (id: string) => steward.get(id)?.live ?? 0;
  const mine = runs.get(projectId) ?? { runs: 0, builders: 0 };
  const open = [...runs.values()].reduce((n, r) => n + r.runs, 0);
  const openJobs = [...steward.values()].reduce((n, s) => n + s.live, 0);
  let lent: string | null = null;
  const builder =
    args.issueSeqs !== undefined && !(args.role !== undefined && judgesOnly(args.role));
  const declared = args.issueSeqs ? await declaredIssues(executor, projectId, args.issueSeqs) : [];
  if (limit && builder) {
    const why = builderLimitRefusal(limit, { runs: mine.builders, issues: declared });
    if (why) {
      const refusal = refuseDevice(
        'RUN_SLOT_UNAVAILABLE',
        `project ${projectId} sets a builder limit: ${why}. No run is opened and nothing running is stopped; ` +
          'declare this run again when a run closes (`forge-runner run close`) or the limit is lifted.',
        '/projectId',
      );
      limitRefusals.add(refusal);
      throw refusal;
    }
  }
  // under a limit the share is the builders' share: a steward, release or judge run neither counts
  // against it nor is refused by it (ISS-1662)
  const inUse = limit ? mine.builders : mine.runs + jobs(projectId);
  // a project running nothing here holds its floor of 1 whatever the box gives the others
  if (inUse > 0 && !(limit && !builder)) {
    if (!box || !known(box)) {
      throw notWorkedOut(deviceId, projectId, box);
    }
    const held = box.projects.find((p) => p.projectId === projectId)?.ceiling;
    if (!held) throw notWorkedOut(deviceId, projectId, box);
    const slots = held.share + held.lent;
    // a lent slot is one no run held when it was lent: the runs open now say whether it still is
    const free = inUse < held.share || (inUse < slots && open + openJobs < (box.capacity ?? 0));
    if (!free) {
      const lend = args.issueSeqs
        ? lendFor({ slots, inUse, issues: declared, room: box.room })
        : null;
      if (!lend?.lent) throw slotRefusal(projectId, box, { slots, lent: held.lent, inUse }, lend);
      lent = lend.why;
    }
  }
  // inside an open the slot is taken: the master's wait a refused declare left is over (ISS-1266)
  if (args.tx) await endSlotWait(args.tx, args.deviceId, args.projectId);
  return lent;
}

/**
 * An open's slot, taken under the box's lock (`run-session.ts:openRunSession`): refused as
 * `refuseRunWithoutSlot` refuses, else the run's metadata, with why it was lent where it was, and
 * what the open answers of it.
 */
export async function takeRunSlot(
  tx: Tx,
  run: { deviceId: string; projectId: string },
  issueSeqs: readonly number[],
  metadata: Record<string, unknown>,
  role?: string,
): Promise<{ metadata: Record<string, unknown>; said: { lent?: string } }> {
  const lent = await refuseRunWithoutSlot({
    deviceId: run.deviceId,
    projectId: run.projectId,
    tx,
    issueSeqs,
    ...(role ? { role } : {}),
  });
  if (!lent) return { metadata, said: {} };
  return { metadata: { ...metadata, [RUN_LENT_METADATA_KEY]: lent }, said: { lent } };
}

/**
 * The declare-time ask (`POST /me/run-sessions/preflight`): refused for want of a slot, it keeps the
 * master's wait (`run-slot-wait.ts`) and answers RUN_SLOT_UNAVAILABLE by name as before. The slot check
 * stays here, so no box accepts a dispatch core will not open. A lent run answers why it was lent.
 */
export async function refuseDeclarationWithoutSlot(args: {
  deviceId: string;
  projectId: string;
  issueKeys: readonly string[];
  issueSeqs: readonly number[];
  requirement?: string;
  requirements?: string[];
  role?: string;
}): Promise<string | null> {
  try {
    return await refuseRunWithoutSlot({
      deviceId: args.deviceId,
      projectId: args.projectId,
      issueSeqs: args.issueSeqs,
      ...(args.role ? { role: args.role } : {}),
    });
  } catch (err) {
    // a builder limit leaves no wait: the steward need not yield a slot that no run is owed
    if (isRefusal(err, 'RUN_SLOT_UNAVAILABLE') && !limitRefusals.has(err as object)) {
      await recordSlotWait(args);
      refreshBoxSlotsLater(args.deviceId);
    }
    throw err;
  }
}
