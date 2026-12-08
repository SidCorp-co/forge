// @direct-test-of packages/core/src/support/room-session-watch.ts
import { describe, expect, it } from 'vitest';
import {
  DOWN_RESTART_GAP_MS,
  type Fault,
  type KeepFacts,
  keepDecision,
} from './room-session-watch.js';

// ISS-1678 BC-5: a room session that is down, or leaves a message unanswered past the set minutes,
// is restarted; the owner is told after three failed restarts, once, and Forge then restarts no more.
const now = new Date('2026-12-08T10:00:00Z');
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);
const down: Fault = { kind: 'down', detail: 'the session is failed' };
const unanswered: Fault = { kind: 'unanswered', detail: 'a message stood 12 minutes', minutes: 12 };

const facts = (over: Partial<KeepFacts>): KeepFacts => ({
  fault: null,
  unansweredMinutes: 10,
  failedRestarts: 0,
  lastRestartAt: null,
  ownerTold: false,
  restartsStand: false,
  ...over,
});

describe('keeping a room session alive (ISS-1678)', () => {
  it('reads a room with no fault healthy, and ends a count a fault left as recovered', () => {
    expect(keepDecision(facts({}), now)).toBe('healthy');
    expect(keepDecision(facts({ failedRestarts: 2, restartsStand: true }), now)).toBe('recovered');
  });

  it('restarts a session that is down, and one whose message stands unanswered', () => {
    expect(keepDecision(facts({ fault: down }), now)).toBe('restarted');
    expect(keepDecision(facts({ fault: unanswered }), now)).toBe('restarted');
  });

  it('lets a restart already made work: a down session for a minute, an unanswered one for its minutes', () => {
    const justNow = new Date(now.getTime() - DOWN_RESTART_GAP_MS + 1_000);
    expect(
      keepDecision(facts({ fault: down, failedRestarts: 1, lastRestartAt: justNow }), now),
    ).toBe('waiting');
    expect(
      keepDecision(
        facts({ fault: unanswered, failedRestarts: 1, lastRestartAt: minutesAgo(9) }),
        now,
      ),
    ).toBe('waiting');
    expect(
      keepDecision(
        facts({ fault: unanswered, failedRestarts: 1, lastRestartAt: minutesAgo(11) }),
        now,
      ),
    ).toBe('restarted');
  });

  it('tells the owner after the third failed restart, once, and then restarts no more', () => {
    const third = { fault: unanswered, failedRestarts: 3, lastRestartAt: minutesAgo(11) };
    expect(keepDecision(facts({ ...third, failedRestarts: 2 }), now)).toBe('restarted');
    expect(keepDecision(facts(third), now)).toBe('owner-told');
    expect(keepDecision(facts({ ...third, ownerTold: true }), now)).toBe('held');
  });
});
