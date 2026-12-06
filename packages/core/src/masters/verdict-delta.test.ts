import { describe, expect, it } from 'vitest';
import { type MasterJudged, nudgeDue } from './verdict.js';

// @direct-test-of packages/core/src/masters/verdict.ts

const quiet = { refusal: null, hooks: 'unheard', turnStartedAgoMs: null };
const due = (added: number | null | undefined, since = 'ran', heldSeconds = 0, agoSeconds = 0) =>
  nudgeDue(
    {
      work: { admissible: 1, owed: 0, liveChecks: 0, waits: [], poolWaits: false, jobPanes: 0 },
      limit: quiet,
      nudge: { digest: 'd1', last: { digest: 'd0', agoSeconds }, since, added, heldSeconds },
    } as unknown as MasterJudged,
    false,
  ).due;

describe('nudgeDue: a pass starts only on new work (ISS-1632)', () => {
  it('work that only left the board starts no pass; a new line does', () => {
    expect(due(0)).toBe(false);
    expect(due(1)).toBe(true);
    expect(due(null)).toBe(true);
    expect(due(undefined)).toBe(true);
  });
});

const same = (since: string, heldSeconds: number) =>
  nudgeDue(
    {
      work: { admissible: 1, owed: 0, liveChecks: 0, waits: [], poolWaits: false, jobPanes: 0 },
      limit: quiet,
      nudge: {
        digest: 'd1',
        last: { digest: 'd1', agoSeconds: 3600 },
        since,
        added: 0,
        heldSeconds,
      },
    } as unknown as MasterJudged,
    false,
  ).due;

describe('nudgeDue: an unchanged board starts no pass (ISS-1632)', () => {
  it('a nudge that read unreported is not re-asked on the same work, at any age', () => {
    expect(same('unreported', 0)).toBe(false);
    expect(same('unreported', 3600)).toBe(false);
  });

  it('a nudge that started no turn is retried a bounded while, then left', () => {
    expect(same('no_turn', 0)).toBe(true);
    expect(same('no_turn', 899)).toBe(true);
    expect(same('no_turn', 900)).toBe(false);
  });
});
