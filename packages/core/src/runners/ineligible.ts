/**
 * Why each registered runner of a project cannot be handed work right now.
 *
 * `onlineCapableDeviceIds` answers WHETHER any box is eligible and nothing
 * answered why not, so `NO_RUNNER_ONLINE` named no act for a box that is up,
 * heartbeating and `draining` (ISS-1127). Database reads alone, because
 * `collectReleaseBlockers` promises to reach no network.
 */

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { idList } from '../db/raw-sql.js';
import { rowsPerProject } from '../db/read-memo.js';
import type { RunnerStatus } from '../db/schema.js';
import { atLeastVersion, CLAIM_MIN_RUNNER } from './device-cap.js';
import { livenessSeconds } from './liveness-sql.js';

export type RunnerHoldReason =
  | 'device-disabled'
  | 'retired'
  | 'never-connected'
  | 'disconnected'
  | 'stale'
  | 'auth'
  | 'rate-limited'
  | 'quarantined'
  | 'provisioning'
  | 'below-floor';

/** The columns the dispatch filter reads, plus the one name a screen shows. */
export interface RunnerLivenessRow {
  /** `devices.name` — what the Runners tab names a box; `runners.name` is on no screen. */
  deviceName: string;
  status: RunnerStatus;
  lastSeenAt: Date | null;
  limitReason: string | null;
  rateLimitedUntil: Date | null;
  /** The reset the account printed: its claim, said beside the next try only where one was printed. */
  limitPrintedResetAt: Date | null;
  quarantinedUntil: Date | null;
  provisionStatus: string;
  deviceDisabledAt: Date | null;
  deviceAgentVersion: string | null;
}

export interface RunnerHold {
  deviceName: string;
  reason: RunnerHoldReason;
  /** The reading itself, where naming it tells the operator which box to open. */
  detail?: string;
  /** `rate-limited` only: the reset the account printed, to the minute; absent where it printed none. */
  printedReset?: string;
  /** Seconds since its last heartbeat; null where it has never reported. */
  lastSeenSeconds: number | null;
  /** Inside the dispatch window. On EVERY hold: a box can be retired and silent
   *  at once, and a clause calling that one reporting is the same omission. */
  reporting: boolean;
}
function secondsSince(at: Date, now: Date): number {
  return Math.max(0, Math.round((now.getTime() - at.getTime()) / 1000));
}

function reasonFor(
  row: RunnerLivenessRow,
  now: Date,
  fresh: boolean,
): { reason: RunnerHoldReason; detail?: string; printedReset?: string } | null {
  if (row.deviceDisabledAt !== null) return { reason: 'device-disabled' };
  if (row.status === 'draining' || row.status === 'disabled') {
    return { reason: 'retired', detail: row.status };
  }
  if (row.status === 'offline') {
    return row.lastSeenAt === null ? { reason: 'never-connected' } : { reason: 'disconnected' };
  }
  if (row.lastSeenAt === null) return { reason: 'never-connected' };
  if (!fresh) return { reason: 'stale' };
  if (row.limitReason === 'auth') return { reason: 'auth' };
  // the next try, never the reset the account printed (ISS-276)
  if (row.rateLimitedUntil !== null && row.rateLimitedUntil > now) {
    const printed = row.limitPrintedResetAt;
    return {
      reason: 'rate-limited',
      detail: row.rateLimitedUntil.toISOString(),
      ...(printed === null ? {} : { printedReset: `${printed.toISOString().slice(0, 16)}Z` }),
    };
  }
  if (row.quarantinedUntil !== null && row.quarantinedUntil > now) {
    return { reason: 'quarantined', detail: row.quarantinedUntil.toISOString() };
  }
  if (row.provisionStatus !== 'ready') {
    return { reason: 'provisioning', detail: row.provisionStatus };
  }
  if (!atLeastVersion(row.deviceAgentVersion, CLAIM_MIN_RUNNER)) {
    return { reason: 'below-floor', detail: row.deviceAgentVersion ?? 'unreported' };
  }
  return null;
}

/** The reading this box is held by, or `null` where it would be dispatched to. */
function classifyRunnerHold(
  row: RunnerLivenessRow,
  now: Date = new Date(),
  // `runnerFresh` is `last_seen_at > now() - livenessSeconds()`, strictly, so
  // the comparison below is `<` and the window comes from the same seconds.
  livenessMs: number = livenessSeconds() * 1000,
): RunnerHold | null {
  const lastSeenSeconds = row.lastSeenAt === null ? null : secondsSince(row.lastSeenAt, now);
  const fresh = row.lastSeenAt !== null && now.getTime() - row.lastSeenAt.getTime() < livenessMs;
  const found = reasonFor(row, now, fresh);
  if (!found) return null;
  return {
    deviceName: row.deviceName,
    reason: found.reason,
    ...(found.detail === undefined ? {} : { detail: found.detail }),
    ...(found.printedReset === undefined ? {} : { printedReset: found.printedReset }),
    lastSeenSeconds,
    reporting: fresh,
  };
}

interface RunnerLivenessSqlRow extends Record<string, unknown> {
  device_name: string;
  status: RunnerStatus;
  last_seen_at: string | null;
  limit_reason: string | null;
  rate_limited_until: string | null;
  limit_printed_reset_at: string | null;
  quarantined_until: string | null;
  provision_status: string;
  device_disabled_at: string | null;
  device_agent_version: string | null;
}

const asDate = (raw: string | null): Date | null => (raw === null ? null : new Date(raw));

async function readRunnerLiveness(projectId: string): Promise<RunnerLivenessRow[]> {
  // every project's asks before the quiet point are one read (ISS-1070 r6)
  const rows = await rowsPerProject(
    'runnerLiveness',
    projectId,
    async (ids) => [
      ...(await db.execute<RunnerLivenessSqlRow & { project_id: string }>(sql`
    SELECT r.project_id, d.name AS device_name,
           r.status, r.last_seen_at, r.limit_reason, r.rate_limited_until,
           r.limit_printed_reset_at, r.quarantined_until, r.provision_status,
           d.disabled_at AS device_disabled_at, d.agent_version AS device_agent_version
      FROM runners r
      JOIN devices d ON d.id = r.device_id
     WHERE r.project_id IN (${idList(ids)})
     ORDER BY d.name ASC
  `)),
    ],
    (r) => r.project_id,
  );
  return rows.map((r) => ({
    deviceName: r.device_name,
    status: r.status,
    lastSeenAt: asDate(r.last_seen_at),
    limitReason: r.limit_reason,
    rateLimitedUntil: asDate(r.rate_limited_until),
    limitPrintedResetAt: asDate(r.limit_printed_reset_at),
    quarantinedUntil: asDate(r.quarantined_until),
    provisionStatus: r.provision_status,
    deviceDisabledAt: asDate(r.device_disabled_at),
    deviceAgentVersion: r.device_agent_version,
  }));
}

/**
 * Every registered runner that could not take work, with its reading. Asked only
 * where no device came back eligible, and a device is eligible when ANY of its
 * rows passes — so then every row is held and every reading is a reason.
 */
export async function releaseIneligibleRunners(projectId: string): Promise<RunnerHold[]> {
  const rows = await readRunnerLiveness(projectId);
  const now = new Date();
  const held: RunnerHold[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const hold = classifyRunnerHold(row, now);
    if (!hold) continue;
    const key = `${hold.deviceName}|${hold.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    held.push(hold);
  }
  return held;
}

export function limitEndOfEveryBuilder(rows: readonly RunnerLivenessRow[], now: Date): Date | null {
  const builders = rows
    .map((row) => ({ row, hold: classifyRunnerHold(row, now) }))
    .filter(({ hold }) => hold?.reason !== 'retired' && hold?.reason !== 'device-disabled');
  if (builders.length === 0 || builders.some(({ hold }) => hold?.reason !== 'rate-limited'))
    return null;
  return new Date(Math.min(...builders.map(({ row }) => row.rateLimitedUntil?.getTime() ?? 0)));
}

export async function limitHoldsEveryBuilder(
  projectId: string,
  now: Date = new Date(),
): Promise<Date | null> {
  return limitEndOfEveryBuilder(await readRunnerLiveness(projectId), now);
}
