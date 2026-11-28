import { saidDisagreements } from '@forge/contracts/said';
import { describe, expect, it } from 'vitest';
import { type MasterJudged, masterVerdict as masterVerdict_ } from './verdict.js';

/** Every verdict's English is the sentence it says (`saidDisagreements`). */
const masterVerdict = ((...a: Parameters<typeof masterVerdict_>) => {
  const v = masterVerdict_(...a);
  expect(saidDisagreements(v)).toEqual([]);
  return v;
}) as typeof masterVerdict_;

function judged(over: Partial<MasterJudged> = {}): MasterJudged {
  return {
    restarting: null,
    terminal: true,
    standing: 'proceed',
    pane: 'absent',
    capability: null,
    serversReadable: true,
    work: { admissible: 1, owed: 0, liveChecks: 0, waits: [], poolWaits: false, jobPanes: 0 },
    conversation: { id: 'conv-1', transcript: 'present', elsewhere: 'none' },
    placement: null,
    holding: { kind: 'nothing' },
    turn: { kind: 'ended' },
    idle: {
      noWorkForSeconds: 0,
      pane: null,
      children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
    },
    limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
    nudge: { digest: 'd1', last: null, since: 'unreported' },
    ...over,
  };
}

const online = { runnerStatus: 'online', exclusive: false, passOpen: false, archivedAt: null };

// ISS-1494: a box bound only for work that declares what it needs takes no resident master.
describe('an exclusive runner takes no master', () => {
  it('withholds with or without a pane up, and places where it is not exclusive', () => {
    const exclusive = { ...online, exclusive: true };
    for (const pane of ['absent', 'alive'] as const) {
      expect(masterVerdict(judged({ pane }), exclusive)).toMatchObject({
        act: 'withhold',
        reason: 'runner_exclusive',
      });
    }
    expect(masterVerdict(judged(), online).act).toBe('place');
  });
});
