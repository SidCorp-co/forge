// A script-kind schedule's fire (ISS-618): the script runs in the script sandbox (REQ-37), which a
// chat computation runs in too, and no agent session is started (REQ-87 BC-4). ctx.log and
// ctx.notify are as they were (BC-10); ctx.forge.get reads the run's project as the person the fire
// acts for (whoever pressed run, else the schedule's owner), and the fire records who that was and
// every read it made with its status (BC-9). A schedule that declares ops calls (REQ-87 BC-1) has
// them checked read-only before the script runs at all; a declaration that is not read-only fails
// the fire by name with nothing run. ctx.feedback.file files on the schedule's own project (BC-2),
// and ctx.state is what the last successful firing left (BC-3), written back only when this one
// succeeds. Every call, filing and state change is recorded on the fire.

import {
  type ScriptFiling,
  type ScriptOpsCall,
  type ScriptOpsDeclaration,
  type ScriptRead,
  storedScriptOpsSchema,
} from '@forge/contracts/script-sandbox';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { schedules } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { openForgeReader, runScript } from '../sandbox/index.js';
import type { DispatchScheduleInput, RoutedFire } from './dispatch-types.js';
import { recordGateRead } from './fires.js';
import { schedulesPorts } from './ports.js';
import { resolveScheduleTargetProject } from './release-batch-dispatch.js';
import { scheduledAsker } from './scheduled-session.js';
import { openFiler } from './script-feedback.js';
import { openOpsCaller, opsRefusals } from './script-ops.js';

const GATE_NO_VERDICT = 'SCHEDULE_GATE_NO_VERDICT';
const SCRIPT_BLIND = 'SCRIPT_FIRE_BLIND';
const SCRIPT_WALL_MS = 30_000;
const SCRIPT_MEMORY_MB = 64;
const MAX_OUTPUT_CHARS = 16_000;
/** How long past the run's wall cap its read token lives, so it never outlives the run by more. */
const TOKEN_MARGIN_MS = 5_000;

function truncate(text: string): string {
  return text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n…[truncated]` : text;
}

/** The schedule's declaration and state as they stand now, read at the fire. */
async function doorsOf(
  scheduleId: string,
): Promise<{ ops: unknown; state: Record<string, unknown> | null }> {
  const [row] = await db
    .select({ ops: schedules.ops, state: schedules.scriptState })
    .from(schedules)
    .where(eq(schedules.id, scheduleId))
    .limit(1);
  return { ops: row?.ops ?? null, state: row?.state ?? null };
}

export interface GateWake {
  wake: { why: string | null; output: string; record: ScriptRecord };
}

type ScriptRecord = {
  runAs: string | null;
  reads: ScriptRead[];
  opsCalls: ScriptOpsCall[];
  filings: ScriptFiling[];
  stateAfter: Record<string, unknown> | null;
};

export function readScheduleGate(
  input: DispatchScheduleInput,
  fireId: string,
): Promise<RoutedFire | GateWake> {
  return fireScript(input, fireId, true);
}

const wakeNote = (why: string | null): string =>
  `You were woken by this schedule's own read, not by the clock alone: ${why ?? 'its script returned wake: true and said nothing more'}. The read is on this fire's record.`;

/**
 * The gate a prompt, daily_review or cleanup schedule may carry: with no script, nothing is read and
 * the kind goes on as it did. With one, `skip` is the fire it ended (no change and no crossed
 * threshold wakes nobody, `skipped: no-change` with the read on its record; a blind or verdictless
 * script is `failed`), and `note` is what the woken run is told about why it was woken.
 */
export async function gateBeforeWake(
  input: DispatchScheduleInput,
  fireId: string,
): Promise<{ skip: RoutedFire } | { skip: null; note: string | null }> {
  if (!input.schedule.script) return { skip: null, note: null };
  const read = await readScheduleGate(input, fireId);
  if (!('wake' in read)) return { skip: read };
  await recordGateRead(fireId, { output: read.wake.output, ...read.wake.record });
  return { skip: null, note: wakeNote(read.wake.why) };
}

export function routeScheduleScriptFire(
  input: DispatchScheduleInput,
  fireId: string,
): Promise<RoutedFire> {
  return fireScript(input, fireId, false) as Promise<RoutedFire>;
}

/**
 * Why a fire that ran to the end saw nothing (VISION: state-never-lies): every ops call it made
 * failed (refused, not run, timed out, or exited non-zero), or the script returned
 * `{ blind: true, why? }` to say it could not read what it watches. Null where it saw something.
 */
export function blindOf(calls: readonly ScriptOpsCall[], value: unknown): string | null {
  const failed = (c: ScriptOpsCall) =>
    c.outcome !== 'answered' || c.timedOut === true || (c.exitCode ?? 0) !== 0;
  if (calls.length > 0 && calls.every(failed)) {
    return `all ${calls.length} ops calls failed (${calls
      .map((c) => `${c.name}: ${c.outcome === 'answered' ? `exit ${c.exitCode}` : c.outcome}`)
      .join(', ')
      .slice(0, 300)}), so the script read nothing`;
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const v = value as { blind?: unknown; why?: unknown };
    if (v.blind === true) {
      return `the script reported itself blind${typeof v.why === 'string' && v.why.trim() ? `: ${v.why.trim().slice(0, 300)}` : ''}`;
    }
  }
  return null;
}

function verdictOf(value: unknown): { wake: boolean; why: string | null } | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as { wake?: unknown; why?: unknown };
  if (typeof v.wake !== 'boolean') return null;
  return { wake: v.wake, why: typeof v.why === 'string' && v.why.trim() ? v.why.trim() : null };
}

async function fireScript(
  input: DispatchScheduleInput,
  fireId: string,
  gate: boolean,
): Promise<RoutedFire | GateWake> {
  const { schedule } = input;

  if (!schedule.script) {
    const error = gate
      ? 'this prompt schedule is gated and has no script'
      : 'this script-kind schedule has no script';
    return {
      result: { ok: false, reason: 'run-failed', status: 'failed', error },
      settle: { status: 'failed', error },
    };
  }

  const resolved = await resolveScheduleTargetProject(input);
  if (!resolved) {
    return {
      result: { ok: false, reason: 'project-not-found', status: 'skipped' },
      settle: { status: 'skipped', reason: 'project-not-found' },
    };
  }
  const { projectId: resolvedProjectId, userId } = resolved;

  // the declaration is checked before anything runs: a call that is not read-only fails the fire by name
  const doors = await doorsOf(schedule.id);
  let decl: ScriptOpsDeclaration | null = null;
  if (doors.ops !== null) {
    // read back by the stored shape, which carries the `script-ops-box-credential` amnesty (ISS-707)
    const parsed = storedScriptOpsSchema.safeParse(doors.ops);
    const refusals = parsed.success
      ? opsRefusals(parsed.data)
      : [
          {
            code: 'SCRIPT_OPS_NOT_READ_ONLY' as const,
            detail: `SCRIPT_OPS_NOT_READ_ONLY: the schedule's ops declaration does not read as one (${parsed.error.issues[0]?.message ?? 'malformed'}); save it again`,
          },
        ];
    if (refusals.length > 0) {
      const error = `the script did not run: ${refusals.map((r) => r.detail).join('; ')}`;
      return {
        result: { ok: false, reason: 'run-failed', status: 'failed', error },
        settle: {
          status: 'failed',
          error,
          refusal: refusals[0]?.code ?? 'SCRIPT_OPS_NOT_READ_ONLY',
          opsCalls: [],
          filings: [],
          stateAfter: null,
        },
      };
    }
    if (parsed.success) decl = parsed.data;
  }

  const owner = scheduledAsker(input.actor, schedule.ownerId);
  const reader = openForgeReader({
    projectId: resolvedProjectId,
    owner,
    ttlMs: SCRIPT_WALL_MS + TOKEN_MARGIN_MS,
  });
  // ops and filings reach the schedule's own project, never a target another slug names
  const ops = openOpsCaller({
    projectId: schedule.projectId,
    decl,
    scheduleName: schedule.name ?? 'script schedule',
  });
  const filer = openFiler({
    projectId: schedule.projectId,
    schedule: { id: schedule.id, name: schedule.name ?? 'script schedule' },
    fireId,
  });
  let outcome: Awaited<ReturnType<typeof runScript>>;
  try {
    outcome = await runScript({
      script: schedule.script,
      projectId: resolvedProjectId,
      params: schedule.params ?? null,
      limits: { wallMs: SCRIPT_WALL_MS, memoryMb: SCRIPT_MEMORY_MB, logChars: MAX_OUTPUT_CHARS },
      read: reader.read,
      ops: { names: ops.names, call: ops.call },
      file: filer.file,
      state: doors.state ?? {},
    });
  } finally {
    await reader.close();
  }

  // a failed firing leaves the state as the last good one did, so a half-run never confirms a breach
  // a blind firing is failed too, so it leaves the state as the last good one did
  const blind = outcome.status === 'success' ? blindOf(ops.calls(), outcome.value) : null;
  const stateAfter = outcome.status === 'success' && !blind ? outcome.state : null;
  if (stateAfter !== null) {
    await db
      .update(schedules)
      .set({ scriptState: stateAfter })
      .where(eq(schedules.id, schedule.id));
  }
  const record = {
    runAs: owner?.userId ?? null,
    reads: reader.reads(),
    opsCalls: ops.calls(),
    filings: filer.filings(),
    stateAfter,
  };

  for (const n of outcome.notifications) {
    try {
      await schedulesPorts().emitNotification({
        userId,
        projectId: resolvedProjectId,
        type: 'schedule_report',
        title: n.title,
        body: n.body ?? null,
        scheduleRunId: fireId,
      });
    } catch (err) {
      logger.error(
        { err, scheduleId: schedule.id, fireId },
        'schedule.dispatch: schedule_report notification delivery failed',
      );
    }
  }

  const output = truncate(outcome.output);
  if (outcome.status === 'failed') {
    const error = outcome.error
      ? `${outcome.error.name}: ${outcome.error.message}`
      : 'the script failed';
    return {
      result: { ok: false, reason: 'run-failed', status: 'failed', error },
      settle: { status: 'failed', error, output, ...record },
    };
  }
  if (blind) {
    const error = `${SCRIPT_BLIND}: ${blind}. The fire ends failed, never success: it counts toward the fail streak, and the script's own read of the world is the thing that is broken`;
    return {
      result: { ok: false, reason: 'run-failed', status: 'failed', error },
      settle: { status: 'failed', error, output, refusal: SCRIPT_BLIND, ...record },
    };
  }
  if (!gate) {
    return {
      result: { ok: true, sessionId: null, status: 'success', resolvedProjectId },
      settle: { status: 'success', output, ...record },
    };
  }
  const verdict = verdictOf(outcome.value);
  if (!verdict) {
    const error = `${GATE_NO_VERDICT}: the gate script of "${schedule.name ?? 'this schedule'}" returned ${JSON.stringify(outcome.value ?? null)?.slice(0, 200)}; it ends with \`return { wake: false }\` where nothing changed and no threshold was crossed, or \`return { wake: true, why: '<what changed>' }\` where the agent is owed a look. No session was started`;
    return {
      result: { ok: false, reason: 'run-failed', status: 'failed', error },
      settle: { status: 'failed', error, output, refusal: GATE_NO_VERDICT, ...record },
    };
  }
  if (verdict.wake) return { wake: { why: verdict.why, output, record } };
  return {
    result: { ok: true, sessionId: null, status: 'skipped', resolvedProjectId },
    settle: { status: 'skipped', reason: 'no-change', output, ...record },
  };
}
