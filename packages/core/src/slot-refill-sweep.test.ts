// @direct-test-of packages/core/src/slot-refill-sweep.ts
import { describe, expect, it, vi } from 'vitest';
import {
  forgetShortfalls,
  readingOf,
  type SlotReading,
  shortfallsDue,
  sweepSlotRefill,
} from './slot-refill-sweep.js';

const T0 = new Date('2026-12-24T06:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const reading = (live: number, queued: number, since = at(0)): SlotReading => ({
  projectId: 'p1',
  live,
  queued,
  max: 10,
  counts: 'slots',
  since: since.toISOString(),
});

describe('a slot left empty beside a waiting queue wakes the master (REQ-148 BC-2, BC-3)', () => {
  it('8 live of 10 with a queue for 11 minutes alerts once', () => {
    const woken = new Set<string>();
    expect(shortfallsDue([reading(8, 3)], woken, at(9))).toEqual([]);
    expect(shortfallsDue([reading(8, 3)], woken, at(11))).toHaveLength(1);
  });

  it('10 of 10, or an empty queue, never does', () => {
    for (const r of [reading(10, 3), reading(8, 0)]) {
      expect(shortfallsDue([r], new Set(), at(30))).toEqual([]);
    }
  });

  it('a slot freeing later starts a new stretch, due 10 minutes after it', () => {
    const woken = new Set(['p1|2026-12-24T06:00:00.000Z']);
    expect(shortfallsDue([reading(9, 3)], woken, at(20))).toEqual([]);
    const freed = reading(8, 3, at(15));
    expect(shortfallsDue([freed], woken, at(20))).toEqual([]);
    expect(shortfallsDue([freed], woken, at(26))).toEqual([freed]);
    expect(woken.size, 'the ended stretch is forgotten').toBe(0);
  });

  it('wakes once per stretch: a delivered wake is not repeated, an undelivered one is retried', async () => {
    forgetShortfalls();
    const read = async () => [reading(8, 3, at(100))];
    const wake = vi.fn(async () => ({ delivered: 0 }));
    await sweepSlotRefill(at(111), read, wake);
    expect(wake).toHaveBeenCalledTimes(1);
    wake.mockResolvedValue({ delivered: 1 });
    await sweepSlotRefill(at(112), read, wake);
    await sweepSlotRefill(at(113), read, wake);
    expect(wake).toHaveBeenCalledTimes(2);
  });

  it('under a builder max counts builder runs against it: a steward job holds no builder slot (ISS-2404 c4)', () => {
    const stretch = { builders: 3, since: at(5).toISOString(), buildersSince: at(0).toISOString() };
    const capped = readingOf({
      projectId: 'p1',
      queued: 2,
      slots: { held: 4, inUse: 4 },
      limit: { max: 3, urgentOnly: false },
      stretch,
    });
    expect(capped).toMatchObject({ live: 3, max: 3, counts: 'builders' });
    expect(shortfallsDue([capped], new Set(), at(30)), '3 of 3 builders is no free slot').toEqual(
      [],
    );
    const one = readingOf({
      projectId: 'p1',
      queued: 2,
      slots: { held: 4, inUse: 2 },
      limit: { max: 3, urgentOnly: false },
      stretch: { ...stretch, builders: 1 },
    });
    expect(one).toMatchObject({ live: 1, max: 3, since: stretch.buildersSince });
    const open = readingOf({
      projectId: 'p1',
      queued: 2,
      slots: { held: 3, inUse: 2 },
      limit: null,
      stretch,
    });
    expect(open).toMatchObject({ live: 2, max: 3, counts: 'slots', since: stretch.since });
  });
});
