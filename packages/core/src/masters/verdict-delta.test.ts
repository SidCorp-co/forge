import { describe, expect, it } from 'vitest';
import { type MasterJudged, nudgeDue } from './verdict.js';

// @direct-test-of packages/core/src/masters/verdict.ts

const quiet = { refusal: null, hooks: 'unheard', turnStartedAgoMs: null };
const due = (added: number | null | undefined, since = 'ran') =>
  nudgeDue(
    {
      work: { admissible: 1, owed: 0, liveChecks: 0, waits: [], poolWaits: false, jobPanes: 0 },
      limit: quiet,
      nudge: { digest: 'd1', last: { digest: 'd0', agoSeconds: 0 }, since, added },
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
