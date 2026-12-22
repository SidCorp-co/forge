// @direct-test-of packages/core/src/masters/verdict.ts
import { describe, expect, it } from 'vitest';
import { type MasterJudged, nudgeDue } from './verdict.js';

const facts = (agoSeconds: number, admissible: number) =>
  ({
    work: { admissible, owed: 0, liveChecks: 0, waits: [], poolWaits: false, jobPanes: 0 },
    limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
    nudge: {
      digest: 'same',
      last: { digest: 'same', agoSeconds },
      since: 'ran',
      added: 0,
      heldSeconds: 0,
    },
  }) as unknown as MasterJudged;

describe('a master idle beside work it may take (ISS-2042 c1)', () => {
  it('is nudged an hour after the last nudge though the work did not change', () => {
    expect(nudgeDue(facts(3700, 3), false)).toMatchObject({ due: true });
  });
  it('is not nudged inside the hour, with no admissible work, or with a pass open', () => {
    expect(nudgeDue(facts(600, 3), false).due).toBe(false);
    expect(nudgeDue(facts(3700, 0), false).due).toBe(false);
    expect(nudgeDue(facts(3700, 3), true).due).toBe(false);
  });
});
