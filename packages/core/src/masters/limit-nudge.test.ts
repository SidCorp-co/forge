import { describe, expect, it } from 'vitest';
import { limitNudge } from './limit-nudge.js';
import { type MasterJudged, nudgeDue } from './verdict.js';

describe('the nudge queued behind a capped pane (ISS-1688)', () => {
  it('names where owed work is read at delivery and carries none of it', () => {
    const line = limitNudge('p-1');
    expect(line).toContain('projects/p-1/masters/owed');
    expect(line).not.toMatch(/ISS-\d|REQ-\d|comment /);
  });

  it('N sweeps across a cap deliver one nudge: a queued one is not asked again', () => {
    // nudged 400 s ago, the capped turn refused 390 s ago; the pane takes nothing until the cap lifts
    let nudgeAgo = 400;
    let refusalAgoMs = 390_000;
    let delivered = 0;
    for (let sweep = 0; sweep < 12; sweep++) {
      const facts = {
        work: { admissible: 0, owed: 0, liveChecks: 0, waits: [], poolWaits: false, jobPanes: 0 },
        limit: {
          refusal: { reason: 'usage_limit', agoMs: refusalAgoMs },
          hooks: 'same',
          turnStartedAgoMs: null,
        },
        nudge: { digest: 'd0', last: { digest: 'd0', agoSeconds: nudgeAgo }, since: 'no_turn' },
      } as unknown as MasterJudged;
      if (nudgeDue(facts, false).due) {
        delivered += 1;
        nudgeAgo = 0;
      }
      nudgeAgo += 301;
      refusalAgoMs += 301_000;
    }
    expect(delivered).toBe(1);
  });
});
