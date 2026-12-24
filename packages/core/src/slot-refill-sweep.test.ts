// @direct-test-of packages/core/src/slot-refill-sweep.ts
import { describe, expect, it, vi } from 'vitest';
import {
  newShortfallLedger,
  type SlotReading,
  shortfallsDue,
  sweepSlotRefill,
} from './slot-refill-sweep.js';

const T0 = new Date('2026-12-24T06:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const reading = (live: number, queued: number): SlotReading => ({
  projectId: 'p1',
  live,
  queued,
  max: 10,
});

describe('a slot left empty beside a waiting queue wakes the master (REQ-148 BC-2, BC-3)', () => {
  it('8 live of 10 with a queue for 11 minutes alerts once', () => {
    const ledger = newShortfallLedger();
    expect(shortfallsDue([reading(8, 3)], ledger, at(0))).toEqual([]);
    expect(shortfallsDue([reading(8, 3)], ledger, at(11))).toEqual(['p1']);
  });

  it('only 9 minutes does not', () => {
    const ledger = newShortfallLedger();
    shortfallsDue([reading(8, 3)], ledger, at(0));
    expect(shortfallsDue([reading(8, 3)], ledger, at(9))).toEqual([]);
  });

  it('10 of 10, or an empty queue, never does', () => {
    for (const r of [reading(10, 3), reading(8, 0)]) {
      const ledger = newShortfallLedger();
      shortfallsDue([r], ledger, at(0));
      expect(shortfallsDue([r], ledger, at(30))).toEqual([]);
    }
  });

  it('a refill in between restarts the clock', () => {
    const ledger = newShortfallLedger();
    shortfallsDue([reading(8, 3)], ledger, at(0));
    shortfallsDue([reading(10, 3)], ledger, at(8));
    shortfallsDue([reading(9, 3)], ledger, at(9));
    expect(shortfallsDue([reading(9, 3)], ledger, at(15))).toEqual([]);
    expect(shortfallsDue([reading(9, 3)], ledger, at(20))).toEqual(['p1']);
  });

  it('wakes once per stretch: a delivered wake is not repeated, an undelivered one is retried', async () => {
    const read = async () => [reading(8, 3)];
    const wake = vi.fn(async () => ({ delivered: 0 }));
    await sweepSlotRefill(at(100), read, wake);
    await sweepSlotRefill(at(111), read, wake);
    expect(wake).toHaveBeenCalledTimes(1);
    wake.mockResolvedValue({ delivered: 1 });
    await sweepSlotRefill(at(112), read, wake);
    await sweepSlotRefill(at(113), read, wake);
    expect(wake).toHaveBeenCalledTimes(2);
  });
});
