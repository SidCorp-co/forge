// One notice per offline episode of a paired device and one when it is back, keyed on the stale detector's
// offline move so the owner-notice door hands each once; an episode under the debounce raises none (ISS-2284).

import { sql } from 'drizzle-orm';
import { db } from './db/client.js';
import { logger } from './lib/logger.js';
import type { Timer } from './schedules/index.js';
import { handOwnerNotice } from './support/index.js';

type OwnerNotice = Parameters<typeof handOwnerNotice>[0];
export const PRESENCE_DEBOUNCE_MINUTES = 15;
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
  return a.backAt.getTime() - a.offAt.getTime() >= debounce ? 'back' : null;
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
async function episodesOf(now: Date): Promise<EpisodeRow[]> {
  const since = new Date(now.getTime() - PRESENCE_WINDOW_HOURS * 3_600_000).toISOString();
  return [
    ...((await db.execute(sql`
    SELECT d.id::text AS device_id, d.name, d.owner_id::text AS owner_id, d.status,
           off.id::text AS off_id, off.created_at AS off_at, back.created_at AS back_at,
           d.last_seen_at,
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
        SELECT k.id, k.created_at FROM kernel_transitions k
         WHERE k.entity = 'device' AND k.entity_id = d.id
           AND k.from_status = 'online' AND k.to_status = 'offline'
         ORDER BY k.created_at DESC LIMIT 1
      ) off ON true
      LEFT JOIN LATERAL (
        SELECT k.created_at FROM kernel_transitions k
         WHERE k.entity = 'device' AND k.entity_id = d.id
           AND k.to_status = 'online' AND k.created_at >= off.created_at
         ORDER BY k.created_at LIMIT 1
      ) back ON true
     WHERE d.disabled_at IS NULL AND d.status IN ('online', 'offline')
       AND off.created_at >= ${since}::timestamptz
  `)) as unknown as Iterable<EpisodeRow>),
  ];
}

const at = (v: string | Date) => new Date(v);
const minutesBetween = (a: Date, b: Date) =>
  Math.max(0, Math.round((b.getTime() - a.getTime()) / MINUTE));
/** A change older than the catch-up window (or the sweep's last run, if earlier) is not told late. */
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
    change === 'back' ? (backAt as Date) : new Date(offAt.getTime() + PRESENCE_DEBOUNCE_MINUTES * MINUTE);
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
