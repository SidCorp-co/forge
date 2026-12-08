// @direct-test-of packages/core/src/support/reply-replay-release.ts
// @direct-test-of packages/core/src/support/reply-replay-store.ts
// ISS-1534 (orchestrator ruling 2026-12-09): the release replay reopens only what repeats. A breach of a
// room's computational rule, or a replayed thread's finding, reopens its issue only where the same room
// (thread) and rule is on the project's PREVIOUS replay row as kept; a first sighting is a warning in the
// report. Each break is planted: one breach, a repeat, another room, another rule, and the red of the old
// gate (a first breach reopening) was seen before this file passed.
import { describe, expect, it } from 'vitest';
import {
  memoryStore,
  ROOM,
  roomMetrics as room,
  run,
  wordy,
} from './reply-replay-release.fixture.js';
import type { PreviousReplay } from './reply-replay-store.js';

const both = { 'planted-thread-id-1': [ROOM], 'planted-thread-id-2': [ROOM] };
const PREV_LEDGER_B: PreviousReplay = {
  version: '1.2.2',
  findings: [],
  barBreaches: [{ room: 'room-b', rule: 'ledger_text' }],
};
const breaching = [room({}), room({ room: 'room-b', ledgered: 1 })];

describe('a replay reopens only what repeats on the previous replay (ISS-1534)', () => {
  it('planted red: a first breach is a warning in the report and reopens no one; the same room and rule on the next replay reopens its owner', async () => {
    const first = memoryStore(both);
    const once = await run({ store: first.store, rooms: async () => breaching });
    expect(once.reopened).toEqual([]);
    expect(first.checks.get('run-1')?.reopened).toEqual([]);
    expect(first.checks.get('run-1')?.reason).toContain(
      'warning only, first sighting (reopens only if it repeats on the next replay): room room-b, rule ledger_text',
    );
    // the breach is kept on the row, and that kept row is what the next replay reads
    expect(first.saved[0]?.barBreaches).toEqual([{ room: 'room-b', rule: 'ledger_text' }]);
    const next = memoryStore(both, [], first.saved[0] ?? null);
    const twice = await run({ store: next.store, rooms: async () => breaching });
    expect(twice.reopened).toEqual(['owner-1534']);
    expect(twice.whats.join(' ')).toContain('room room-b, rule ledger_text');
  });

  it('planted red: another room or another rule than the previous replay breached is no repeat', async () => {
    const otherRoom = await run({
      store: memoryStore(both, [], {
        ...PREV_LEDGER_B,
        barBreaches: [{ room: 'room-c', rule: 'ledger_text' }],
      }).store,
      rooms: async () => breaching,
    });
    expect(otherRoom.reopened).toEqual([]);
    const otherRule = await run({
      store: memoryStore(both, [], {
        ...PREV_LEDGER_B,
        barBreaches: [{ room: 'room-b', rule: 'burst' }],
      }).store,
      rooms: async () => breaching,
    });
    expect(otherRule.reopened).toEqual([]);
    const noRules = await run({
      store: memoryStore(both, [], { ...PREV_LEDGER_B, barBreaches: null }).store,
      rooms: async () => breaching,
    });
    expect(noRules.reopened).toEqual([]);
  });

  it('a repeat reopens only the repeated rule: a rule that is new this time stays a warning', async () => {
    const out = await run({
      store: memoryStore(both, [], PREV_LEDGER_B).store,
      rooms: async () => [room({ room: 'room-b', ledgered: 1, maxBurst: 4 })],
    });
    expect(out.reopened).toEqual(['owner-1534']);
    expect(out.whats.join(' ')).toContain('rule ledger_text');
    expect(out.whats.join(' ')).not.toContain('rule burst');
    expect(out.outcome?.report.reason).toContain('room room-b, rule burst');
  });

  it('a finding on another thread or another rule than the previous replay drew is no repeat', async () => {
    const first = memoryStore(both);
    await run({ store: first.store, model: wordy });
    const prev = first.saved[0];
    if (!prev) throw new Error('no previous replay kept');
    const otherThread = prev.findings.map((f) => ({ ...f, thread: 'elsewhere' }));
    const otherRule = prev.findings.map((f) => ({ ...f, rule: 'some_other_rule' }));
    for (const findings of [otherThread, otherRule]) {
      const { store } = memoryStore(both, [], { ...prev, findings });
      const out = await run({ store, model: wordy });
      expect(out.outcome?.report.verdict).toBe('fail');
      expect(out.reopened).toEqual([]);
    }
  });
});
