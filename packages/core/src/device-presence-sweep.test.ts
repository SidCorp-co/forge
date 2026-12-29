// ISS-2284 c90: a wake shorter than the stable stretch is part of the outage, never a recovery.

import { describe, expect, it } from 'vitest';
import {
  catchUpFrom,
  outageOf,
  PRESENCE_DEBOUNCE_MINUTES,
  PRESENCE_STABLE_MINUTES,
  type PresenceMove,
  presenceNoticeOf,
} from './device-presence-sweep.js';

const T0 = Date.parse('2026-12-28T23:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000);

function replay(timeline: Array<[number, 'online' | 'offline']>, endMin: number) {
  const told: Array<[number, string]> = [];
  const keys = new Set<string>();
  for (let m = 0; m <= endMin; m += 1) {
    const seen = timeline.filter(([min]) => min <= m);
    const moves: PresenceMove[] = seen.map(([min, to], i) => ({
      id: `k${i}`,
      from: to === 'online' ? 'offline' : 'online',
      to,
      at: at(min),
    }));
    const outage = outageOf(moves);
    if (!outage) continue;
    const row = {
      device_id: 'd1',
      name: 'laptop',
      owner_id: 'u1',
      status: seen.at(-1)?.[1] ?? 'online',
      off_id: outage.offId,
      off_at: outage.offAt,
      back_at: outage.backAt,
      last_seen_at: null,
      project_id: 'p1',
    };
    const key = presenceNoticeOf(row, at(m), catchUpFrom(at(m), at(m - 1)))?.key;
    if (!key || keys.has(key)) continue;
    keys.add(key);
    told.push([m, key.split(':')[2] as string]);
  }
  return told;
}

describe('device presence: outages and recoveries (ISS-2284 c90)', () => {
  it('a laptop waking 30 s each hour for 6 hours raises no notice beyond its first offline', () => {
    const timeline: Array<[number, 'online' | 'offline']> = [[0, 'offline']];
    for (let h = 1; h <= 6; h += 1) timeline.push([60 * h, 'online'], [60 * h + 2, 'offline']);
    expect(replay(timeline, 7 * 60)).toEqual([[PRESENCE_DEBOUNCE_MINUTES, 'offline']]);
  });

  it('a device down 2 h that comes back and stays up is told once each way', () => {
    expect(
      replay(
        [
          [0, 'offline'],
          [120, 'online'],
        ],
        180,
      ),
    ).toEqual([
      [PRESENCE_DEBOUNCE_MINUTES, 'offline'],
      [120 + PRESENCE_STABLE_MINUTES, 'back'],
    ]);
  });

  it('a stretch of the stable minutes stays in the outage; one minute longer is a recovery', () => {
    const up = PRESENCE_STABLE_MINUTES;
    const drop = (stretch: number) =>
      replay(
        [
          [0, 'offline'],
          [60, 'online'],
          [60 + stretch, 'offline'],
        ],
        120,
      );
    expect(drop(up)).toEqual([[PRESENCE_DEBOUNCE_MINUTES, 'offline']]);
    expect(drop(up + 1)).toEqual([
      [PRESENCE_DEBOUNCE_MINUTES, 'offline'],
      [60 + up, 'back'],
      [61 + up + PRESENCE_DEBOUNCE_MINUTES, 'offline'],
    ]);
  });
});
