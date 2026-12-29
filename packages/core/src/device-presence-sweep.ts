// One notice per outage of a paired device and one when it stayed back, keyed on the offline move that opened
// the outage; an outage under the debounce raises none, and a short wake stays inside its outage (ISS-2284).

import { sql } from 'drizzle-orm';
import { db } from './db/client.js';
import { logger } from './lib/logger.js';
import type { Timer } from './schedules/index.js';
import { handOwnerNotice } from './support/index.js';

type OwnerNotice = Parameters<typeof handOwnerNotice>[0];
export const PRESENCE_DEBOUNCE_MINUTES = 15;
export const PRESENCE_STABLE_MINUTES = 10;
export const PRESENCE_WINDOW_HOURS = 24;
export const PRESENCE_CATCH_UP_MINUTES = 30;

const MINUTE = 60_000;
const roomlessLogged = new Set<string>();
let lastSweepAt: Date | null = null;

export type PresenceChange = 'offline' | 'back' | null;
export function presenceChangeOf(a: {
  status: string;
  offAt: Date;
  backAt: Date | null;
  now: Date;
}): PresenceChange {
  const debounce = PRESENCE_DEBOUNCE_MINUTES * MINUTE;
  if (a.backAt === null)
    return a.status === 'offline' && a.now.getTime() - a.offAt.getTime() >= debounce
      ? 'offline'
      : null;
  if (a.status !== 'online') return null;
  if (a.now.getTime() - a.backAt.getTime() < PRESENCE_STABLE_MINUTES * MINUTE) return null;
  return a.backAt.getTime() - a.offAt.getTime() >= debounce ? 'back' : null;
}

export interface PresenceMove {
  id: string;
  from: string | null;
  to: string;
  at: Date;
}
/** A stretch no longer than the stable one was never told back, so the outage opens before it. */
export function outageOf(
  moves: readonly PresenceMove[],
): { offId: string; offAt: Date; backAt: Date | null } | null {
  const sorted = [...moves].sort((x, y) => x.at.getTime() - y.at.getTime());
  const isOff = (m: PresenceMove) => m.from === 'online' && m.to === 'offline';
  const lastBefore = (end: number, ok: (m: PresenceMove) => boolean) => {
    for (let i = end - 1; i >= 0; i -= 1) if (ok(sorted[i] as PresenceMove)) return i;
    return -1;
  };
  const lastOff = lastBefore(sorted.length, isOff);
  if (lastOff < 0) return null;
  const backAt = sorted.slice(lastOff + 1).find((m) => m.to === 'online')?.at ?? null;
  let open = lastOff;
  for (;;) {
    const wake = lastBefore(open, (m) => m.to === 'online');
    if (wake < 0) break;
    const up =
      (sorted[open] as PresenceMove).at.getTime() - (sorted[wake] as PresenceMove).at.getTime();
    if (up > PRESENCE_STABLE_MINUTES * MINUTE) break;
    const earlier = lastBefore(wake, isOff);
    if (earlier < 0) break;
    open = earlier;
  }
  const opened = sorted[open] as PresenceMove;
  return { offId: opened.id, offAt: opened.at, backAt };
}

interface EpisodeRow {
  device_id: string;
  name: string;
  owner_id: string;
  status: string;
  off_id: string;
  off_at: string | Date;
  back_at: string | Date | null;
  last_seen_at: string | Date | null;
  project_id: string | null;
}
type DeviceRow = Omit<EpisodeRow, 'off_id' | 'off_at' | 'back_at'> & {
  moves: Array<{ id: string; from: string | null; to: string; at: string }>;
};
async function episodesOf(now: Date): Promise<EpisodeRow[]> {
  const since = new Date(now.getTime() - PRESENCE_WINDOW_HOURS * 3_600_000).toISOString();
  const rows = [
    ...((await db.execute(sql`
    SELECT d.id::text AS device_id, d.name, d.owner_id::text AS owner_id, d.status,
           d.last_seen_at, moves.moves,
           COALESCE(
             (SELECT r.project_id::text FROM runners r JOIN projects p ON p.id = r.project_id
               WHERE r.device_id = d.id AND p.archived_at IS NULL
               ORDER BY r.created_at, r.id LIMIT 1),
             (SELECT p.id::text FROM projects p
               WHERE p.created_by = d.owner_id AND p.archived_at IS NULL
               ORDER BY p.created_at, p.id LIMIT 1)
           ) AS project_id
      FROM devices d
      JOIN LATERAL (
        SELECT json_agg(json_build_object('id', k.id::text, 'from', k.from_status, 'to', k.to_status,
                                          'at', k.created_at) ORDER BY k.created_at, k.id) AS moves,
               bool_or(k.from_status = 'online' AND k.to_status = 'offline') AS went_off
          FROM kernel_transitions k
         WHERE k.entity = 'device' AND k.entity_id = d.id
           AND k.to_status IN ('online', 'offline') AND k.created_at >= ${since}::timestamptz
      ) moves ON moves.went_off
     WHERE d.disabled_at IS NULL AND d.status IN ('online', 'offline')
  `)) as unknown as Iterable<DeviceRow>),
  ];
  return rows.flatMap(({ moves, ...device }) => {
    const outage = outageOf(moves.map((m) => ({ ...m, at: new Date(m.at) })));
    return outage
      ? [{ ...device, off_id: outage.offId, off_at: outage.offAt, back_at: outage.backAt }]
      : [];
  });
}

const at = (v: string | Date) => new Date(v);
const minutesBetween = (a: Date, b: Date) =>
  Math.max(0, Math.round((b.getTime() - a.getTime()) / MINUTE));
export function catchUpFrom(now: Date, lastRunAt: Date | null): Date {
  const window = now.getTime() - PRESENCE_CATCH_UP_MINUTES * MINUTE;
  return new Date(Math.min(window, lastRunAt?.getTime() ?? window));
}
export function presenceNoticeOf(row: EpisodeRow, now: Date, since: Date): OwnerNotice | null {
  if (!row.project_id) return null;
  const offAt = at(row.off_at);
  const backAt = row.back_at === null ? null : at(row.back_at);
  const change = presenceChangeOf({ status: row.status, offAt, backAt, now });
  if (!change) return null;
  const changedAt =
    change === 'back'
      ? new Date((backAt as Date).getTime() + PRESENCE_STABLE_MINUTES * MINUTE)
      : new Date(offAt.getTime() + PRESENCE_DEBOUNCE_MINUTES * MINUTE);
  if (changedAt.getTime() < since.getTime()) return null;
  const silentSince = row.last_seen_at && change === 'offline' ? at(row.last_seen_at) : offAt;
  const line =
    change === 'offline'
      ? `Device ${row.name} is offline: no heartbeat since ${silentSince.toISOString()} (${minutesBetween(silentSince, now)} min).`
      : `Device ${row.name} is back online at ${(backAt as Date).toISOString()}, after ${minutesBetween(offAt, backAt as Date)} min offline.`;
  return {
    projectId: row.project_id,
    kind: 'device-presence',
    key: `device-presence:${row.device_id}:${change}:${row.off_id}`,
    lines: [line],
    ask:
      change === 'offline'
        ? 'A paired device stopped heartbeating. Tell its owner in one line, in his language and your own words, which device went offline and since when; no work it carries is promised a time.'
        : 'A paired device that was offline is heartbeating again. Tell its owner in one line, in his language and your own words, which device is back and how long it was gone.',
  };
}
export async function sweepDevicePresence(
  now: Date = new Date(),
  tell: (n: OwnerNotice) => Promise<boolean> = handOwnerNotice,
  lastRunAt: Date | null = null,
): Promise<{ told: number; owed: number }> {
  const out = { told: 0, owed: 0 };
  const since = catchUpFrom(now, lastRunAt);
  for (const row of await episodesOf(now)) {
    const notice = presenceNoticeOf(row, now, since);
    if (!notice) {
      if (!row.project_id && !roomlessLogged.has(row.off_id)) {
        roomlessLogged.add(row.off_id);
        logger.warn(
          { deviceId: row.device_id, ownerId: row.owner_id },
          'device-presence: the device serves no project and its owner created none, so its presence has no room',
        );
      }
      continue;
    }
    out.owed += 1;
    try {
      if (await tell(notice)) out.told += 1;
    } catch (err) {
      logger.error({ err, deviceId: row.device_id }, 'device-presence: handing the notice failed');
    }
  }
  return out;
}

export const devicePresenceTimer: Timer = {
  kind: 'cluster',
  name: 'device-presence',
  cron: '* * * * *',
  run: async () => {
    const now = new Date();
    const out = await sweepDevicePresence(now, handOwnerNotice, lastSweepAt);
    lastSweepAt = now;
    if (out.told > 0) logger.info(out, 'device-presence: sweep told');
  },
};
