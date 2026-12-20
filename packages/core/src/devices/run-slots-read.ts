/**
 * The shell around `run-slots.ts:slotsFor` (ISS-1245): it reads what one box holds now, asks the
 * rule, and refuses a run its project has no free slot for. Nothing else here decides a count.
 *
 * - capacity: `devices.max_subagents`, which the box's runner declares beside `max_job_panes`;
 *   undeclared, it is 0, and the rule then gives each project with work its floor of 1 alone;
 * - in use: the box's run sessions that are running or idle, per project. A queued declaration
 *   holds nothing, so it is not counted;
 * - waiting: each bound project's admissible issues (`admissible.ts`), the parts nobody started,
 *   urgent where one of them is critical or high.
 *
 * A slot is claimed by `run declare` (this door answers its preflight and its open) and given back
 * by the run's close; no row of its own exists.
 */

import {
  RUN_DECLARATION_REFUSAL_METADATA_KEY,
  RUN_LENT_METADATA_KEY,
  RUN_SESSION_KIND,
} from '@forge/contracts/agent-sessions';
import { BOX_MODES } from '@forge/contracts/boxes';
import type { BuilderLimit } from '@forge/contracts/delivery-policy';
import type { MasterSubagentSlots } from '@forge/contracts/master-standing';
import { STARTED_SESSION_STATUSES } from '@forge/contracts/session-machine';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { memoizedRead } from '../db/read-memo.js';
import { devices, issues } from '../db/schema.js';
import { judgesOnly } from '../issues/index.js';
import { lockXact } from '../lib/advisory-lock.js';
import { canonicalIssueKey } from '../lib/issue-ref.js';
import { isRefusal } from '../lib/refusal.js';
import { readAdmissibleIssues } from './admissible.js';
import { costOf, freshBoxHealth, readStoredBoxHealth } from './box-health.js';
import { devicesPorts } from './ports.js';
import { refuseDevice } from './refusals.js';
import { endSlotWait, freshSlotWait, recordSlotWait } from './run-slot-wait.js';
import {
  type BoxAsk,
  type BoxPlan,
  builderLimitRefusal,
  type Lend,
  lendFor,
  lendIdleSlots,
  type SlotDemand,
  slotsFor,
  URGENT_PRIORITIES,
  wantsOf,
} from './run-slots.js';
import { SESSION_SILENCE_TIMEOUT_S } from './session-silence.js';

export { URGENT_PRIORITIES };

/** The run-session statuses that hold a subagent slot: a queued declaration runs nothing yet. */
const HOLDING = STARTED_SESSION_STATUSES;

export interface ProjectSlots {
  projectId: string;
  /** What the rule was asked for: its runs in use and the work waiting for one, a steward job's included. */
  wants: number;
  /** What it may run on this box now: its share (`slotsFor`) and what is lent it (`lendIdleSlots`). */
  slots: number;
  /** Of `slots`, those lent from other projects' unused shares (ISS-1552). */
  lent: number;
  /** Its run sessions holding a subagent on this box now. */
  inUse: number;
  /** Its admissible issues nobody has started. */
  waiting: number;
  urgent: boolean;
  /** The project's own builder limit (`delivery.builders`, ISS-1662): it caps builder runs only; steward and judge runs are held by neither it nor its share. */
  builderLimit: BuilderLimit | null;
}

export interface BoxSlots {
  /** `devices.max_subagents`; null where the box's runner has not declared it. */
  capacity: number | null;
  projects: ProjectSlots[];
}

type Executor = Pick<Tx, 'select' | 'execute'>;

/**
 * The project's builder runs holding a slot on this box: a run declared as `qa` or `reviewer` judges
 * and is no builder, so the builder limit never counts it (ISS-1662).
 */
async function builderRunsOf(
  executor: Executor,
  deviceId: string,
  projectId: string,
): Promise<number> {
  const [row] = (await executor.execute(sql`
    SELECT count(*)::int AS runs
      FROM agent_sessions s LEFT JOIN pipeline_runs r ON r.id = s.pipeline_run_id
     WHERE s.device_id = ${deviceId}
       AND s.project_id = ${projectId}
       AND s.kind = ${RUN_SESSION_KIND}
       AND s.status IN (${sql.join(
         HOLDING.map((h) => sql`${h}`),
         sql`, `,
       )})
       AND NOT (COALESCE(r.metadata ->> 'role', '') ~ '^([a-z][a-z0-9-]*:)?(qa|reviewer)$')
  `)) as unknown as Array<{ runs: number }>;
  return Number(row?.runs ?? 0);
}

async function inUseByProject(executor: Executor, deviceId: string): Promise<Map<string, number>> {
  const rows = (await executor.execute(sql`
    SELECT s.project_id::text AS project_id, count(*)::int AS runs
      FROM agent_sessions s
     WHERE s.device_id = ${deviceId}
       AND s.kind = ${RUN_SESSION_KIND}
       AND s.status IN (${sql.join(
         HOLDING.map((h) => sql`${h}`),
         sql`, `,
       )})
       AND s.project_id IS NOT NULL
     GROUP BY s.project_id`)) as unknown as Array<{ project_id: string; runs: number }>;
  return new Map([...rows].map((r) => [r.project_id, Number(r.runs)]));
}

/**
 * Every project's slots on this box. `declaring` is a project asking for one more: it counts as
 * having work even where none of its issues is admissible (a judge over closed issues, a run over
 * an issue already in progress), since the declaration is that work.
 */
export async function readBoxSlots(
  deviceId: string,
  opts: { declaring?: string; executor?: Executor } = {},
): Promise<BoxSlots> {
  const executor = opts.executor ?? db;
  const [[device], inUse, admissible, steward] = await Promise.all([
    executor
      .select({ maxSubagents: devices.maxSubagents })
      .from(devices)
      .where(eq(devices.id, deviceId))
      .limit(1),
    inUseByProject(executor, deviceId),
    readAdmissibleIssues({ deviceId }),
    devicesPorts().stewardSlotDemand(executor, deviceId),
  ]);
  const waiting = new Map<string, { n: number; urgent: boolean }>();
  // a steward job's due runs per project: no builder limit holds them (ISS-1662)
  const stewardWaiting = new Map<string, number>();
  for (const item of admissible.items) {
    const held = waiting.get(item.projectId) ?? { n: 0, urgent: false };
    waiting.set(item.projectId, {
      n: held.n + 1,
      urgent: held.urgent || URGENT_PRIORITIES.has(item.priority ?? ''),
    });
  }
  // a steward runner job is a run of its project like any other (ISS-1255): live, it holds a slot;
  // due, it is a ready part, urgent where it is a release follow-through
  for (const [projectId, s] of steward) {
    inUse.set(projectId, (inUse.get(projectId) ?? 0) + s.live);
    const held = waiting.get(projectId) ?? { n: 0, urgent: false };
    waiting.set(projectId, { n: held.n + s.waiting, urgent: held.urgent || s.urgent });
    stewardWaiting.set(projectId, s.waiting);
  }
  const ids = new Set([...inUse.keys(), ...waiting.keys()]);
  if (opts.declaring) ids.add(opts.declaring);
  const limits = new Map(
    await Promise.all(
      [...ids].map(async (id) => [id, await devicesPorts().readBuilderLimit(id)] as const),
    ),
  );
  const builderRuns = new Map(
    await Promise.all(
      [...ids].map(async (id) => {
        const max = limits.get(id)?.max ?? null;
        return [id, max === null ? 0 : await builderRunsOf(executor, deviceId, id)] as const;
      }),
    ),
  );
  const demands: SlotDemand[] = [...ids].map((projectId) => {
    const steward = stewardWaiting.get(projectId) ?? 0;
    return {
      projectId,
      wants: wantsOf({
        runs: inUse.get(projectId) ?? 0,
        readyBuilders: (waiting.get(projectId)?.n ?? 0) - steward,
        readySteward: steward,
        builderRuns: builderRuns.get(projectId) ?? 0,
        builderMax: limits.get(projectId)?.max ?? null,
        declaring: projectId === opts.declaring,
      }),
      urgent: waiting.get(projectId)?.urgent ?? false,
    };
  });
  const capacity = device?.maxSubagents ?? null;
  const slots = slotsFor(demands, capacity ?? 0);
  const shares = await Promise.all(
    demands.map(async (d) => {
      const share = slots.get(d.projectId) ?? 0;
      const used = inUse.get(d.projectId) ?? 0;
      return {
        projectId: d.projectId,
        slots: share,
        inUse: used,
        wants: d.wants,
        urgent: d.urgent,
        // only a project under its share can be owed the next free run
        owed: share > used && (await slotOwedTo(deviceId, d.projectId)) !== null,
      };
    }),
  );
  const lentAll = lendIdleSlots(shares, capacity ?? 0);
  // a builder limit caps builder runs at the door (`refuseRunWithoutSlot`, `builderLimitRefusal`); `wants`
  // above counts only the builders it still admits plus waiting steward runs, so steward and judge runs
  // are still lent slots (ISS-1662) and a capped project holds none idle (ISS-1982)
  const lentTo = (id: string) => lentAll.get(id) ?? 0;
  return {
    capacity,
    projects: demands.map((d) => ({
      projectId: d.projectId,
      wants: d.wants,
      slots: (slots.get(d.projectId) ?? 0) + lentTo(d.projectId),
      lent: lentTo(d.projectId),
      builderLimit: limits.get(d.projectId) ?? null,
      inUse: inUse.get(d.projectId) ?? 0,
      waiting: waiting.get(d.projectId)?.n ?? 0,
      urgent: d.urgent,
    })),
  };
}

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
    readBoxSlots(deviceId, { executor }),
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
  const urgent = new Map(box.projects.map((p) => [p.projectId, p.urgent]));
  const demands: SlotDemand[] = [...new Set([...asks.keys(), ...urgent.keys()])].map((id) => ({
    projectId: id,
    wants: box.projects.find((p) => p.projectId === id)?.wants ?? 0,
    urgent: urgent.get(id) ?? false,
    boxes: asks.get(id) ?? [],
  }));
  const answer = slotsFor(demands, box.capacity ?? 0, {
    health: freshBoxHealth(stored, now),
    committed,
    held,
    warmWanted,
  });
  return answer.boxes;
}

/** The box's slots for a read: one read per box inside a read request's memo. */
export function readBoxSlotsForView(deviceId: string): Promise<BoxSlots> {
  return memoizedRead(`runSlots:${deviceId}`, () => readBoxSlots(deviceId));
}

/**
 * Refusals the project's own builder limit made: no slot is short, so neither a master's wait nor a
 * queued declaration is kept for one, and a steward job yields to nothing (ISS-1662).
 */
export const limitRefusals = new WeakSet<object>();

function slotRefusal(projectId: string, box: BoxSlots, mine: ProjectSlots, lend: Lend | null) {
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

/** Whether a declaration refused a slot is lent one run past the project's slots, read now. */
async function lendNow(
  executor: Executor,
  deviceId: string,
  projectId: string,
  mine: ProjectSlots,
  seqs: readonly number[],
): Promise<Lend> {
  const [[device], declared] = await Promise.all([
    executor
      .select({ boxHealth: devices.boxHealth, boxHealthAt: devices.boxHealthAt })
      .from(devices)
      .where(eq(devices.id, deviceId))
      .limit(1),
    declaredIssues(executor, projectId, seqs),
  ]);
  const stored = readStoredBoxHealth(device?.boxHealth, device?.boxHealthAt ?? null);
  return lendFor({
    slots: mine.slots,
    inUse: mine.inUse,
    issues: declared,
    health: freshBoxHealth(stored, new Date()),
  });
}

/**
 * The box run id of a declaration of this project queued on this box for a slot, while the box still
 * re-sends it: one the reaper has not yet ended for silence. Null where none waits.
 */
async function slotWaiter(deviceId: string, projectId: string): Promise<string | null> {
  const [row] = (await db.execute(sql`
    SELECT r.metadata ->> 'boxRunId' AS box_run_id
      FROM agent_sessions s JOIN pipeline_runs r ON r.id = s.pipeline_run_id
     WHERE s.kind = ${RUN_SESSION_KIND} AND s.status = 'queued'
       AND s.project_id = ${projectId} AND s.device_id = ${deviceId}
       AND r.metadata -> ${RUN_DECLARATION_REFUSAL_METADATA_KEY} ->> 'code' = 'RUN_SLOT_UNAVAILABLE'
       AND COALESCE(s.last_heartbeat_at, s.created_at) >= now() - make_interval(secs => ${SESSION_SILENCE_TIMEOUT_S})
     ORDER BY s.created_at
     LIMIT 1
  `)) as unknown as Array<{ box_run_id: string | null }>;
  return row ? (row.box_run_id ?? 'unnamed') : null;
}

/**
 * Who the next free slot of this project on this box is owed to, while one waits: a declaration the box
 * queued and still re-sends (ISS-1260), or the master's own wait a preflight refused for a slot left
 * (ISS-1266). Null where nobody waits.
 */
async function slotOwedTo(deviceId: string, projectId: string): Promise<string | null> {
  const queued = await slotWaiter(deviceId, projectId);
  if (queued) return `a run declaration queued for a slot on this box (run ${queued})`;
  const wait = await freshSlotWait(deviceId, projectId);
  if (!wait) return null;
  const over = [...wait.issueKeys, ...(wait.requirement ? [wait.requirement] : [])].join(', ');
  return `a master refused a slot on this box at ${wait.at}${over ? ` over ${over}` : ''}, waiting for its next declare`;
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
  const box = await readBoxSlots(args.deviceId, {
    declaring: args.projectId,
    ...(args.tx ? { executor: args.tx } : {}),
  });
  const mine = box.projects.find((p) => p.projectId === args.projectId);
  if (!mine) throw new Error('refuseRunWithoutSlot: the declaring project was not allocated');
  let lent: string | null = null;
  // the project's own builder limit holds a declaration over issues first; a steward job names none (ISS-1662)
  const judges = args.role !== undefined && judgesOnly(args.role);
  const limited = mine.builderLimit !== null;
  const builder = args.issueSeqs !== undefined && !judges;
  // under a limit the share is a builders' share: a steward, release or judge run neither counts against it
  // nor is refused by it (ISS-1662), so only builder runs are read and compared below
  let inUse = mine.inUse;
  if (mine.builderLimit && builder && args.issueSeqs) {
    const [runs, declared] = await Promise.all([
      builderRunsOf(args.tx ?? db, args.deviceId, args.projectId),
      declaredIssues(args.tx ?? db, args.projectId, args.issueSeqs),
    ]);
    inUse = runs;
    const why = builderLimitRefusal(mine.builderLimit, {
      runs,
      issues: declared,
    });
    if (why) {
      const refusal = refuseDevice(
        'RUN_SLOT_UNAVAILABLE',
        `project ${args.projectId} sets a builder limit: ${why}. No run is opened and nothing running is stopped; ` +
          'declare this run again when a run closes (`forge-runner run close`) or the limit is lifted.',
        '/projectId',
      );
      limitRefusals.add(refusal);
      throw refusal;
    }
  }
  if (limited && !builder) {
    // no builder: neither the limit nor its share governs it
  } else if (inUse >= mine.slots) {
    const lend = args.issueSeqs
      ? await lendNow(
          args.tx ?? db,
          args.deviceId,
          args.projectId,
          { ...mine, inUse },
          args.issueSeqs,
        )
      : null;
    if (!lend?.lent) throw slotRefusal(args.projectId, box, mine, lend);
    lent = lend.why;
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
    }
    throw err;
  }
}
