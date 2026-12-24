import { describe, expect, it } from 'vitest';
import {
  latestSign,
  SUSPECT_AFTER_MS,
  SUSPECT_ANSWER_MS,
  silentRunVerdict,
} from './silent-run-verdict.js';

const T0 = new Date('2026-12-24T00:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const MIN = 60_000;

describe('silentRunVerdict (ISS-2136)', () => {
  it('marks a run with no sign for 45 minutes a suspect, and not a minute sooner', () => {
    expect(silentRunVerdict({ now: at(44 * MIN), lastSignAt: T0, suspectedAt: null })).toEqual({
      act: 'none',
    });
    expect(
      silentRunVerdict({ now: at(SUSPECT_AFTER_MS), lastSignAt: T0, suspectedAt: null }),
    ).toEqual({
      act: 'suspect',
    });
  });

  // criterion 2: freed within 80 min = 45 to suspect + 30 for the answer, with a sweep every 5
  it('ends a suspect no one answered after a further 30 minutes, and not sooner', () => {
    const suspectedAt = at(45 * MIN);
    expect(silentRunVerdict({ now: at(45 * MIN + 29 * MIN), lastSignAt: T0, suspectedAt })).toEqual(
      { act: 'none' },
    );
    expect(
      silentRunVerdict({ now: at(45 * MIN + SUSPECT_ANSWER_MS), lastSignAt: T0, suspectedAt }),
    ).toEqual({ act: 'end' });
  });

  it('never flags a run whose last sign is inside the window', () => {
    for (const quiet of [0, 10, 44]) {
      expect(
        silentRunVerdict({
          now: at(10 * 60 * MIN),
          lastSignAt: at(10 * 60 * MIN - quiet * MIN),
          suspectedAt: null,
        }),
      ).toEqual({ act: 'none' });
    }
  });

  it('withdraws the mark when the run shows a sign after it, and does not end it', () => {
    const suspectedAt = at(45 * MIN);
    expect(silentRunVerdict({ now: at(200 * MIN), lastSignAt: at(46 * MIN), suspectedAt })).toEqual(
      { act: 'clear' },
    );
  });

  it('treats a master answer (a sign at the mark or after) as the clock restarting', () => {
    const suspectedAt = at(45 * MIN);
    expect(silentRunVerdict({ now: at(60 * MIN), lastSignAt: at(50 * MIN), suspectedAt })).toEqual({
      act: 'clear',
    });
    expect(
      silentRunVerdict({ now: at(94 * MIN), lastSignAt: at(50 * MIN), suspectedAt: null }),
    ).toEqual({ act: 'none' });
    expect(
      silentRunVerdict({ now: at(95 * MIN), lastSignAt: at(50 * MIN), suspectedAt: null }),
    ).toEqual({ act: 'suspect' });
  });
});

// criterion 4 (judge A, de6ad78d30): the box beats every held run about every 5 minutes, so a beat
// counted as a sign kept a zombie unsuspected forever. `latestSign` takes no beat, and the reaper feeds it
// only turn rows, lease writes, the master's answer and the declaration.
describe('latestSign: a box beat is no sign of work (ISS-2136)', () => {
  it('a run that only beats for 45 minutes becomes a suspect', () => {
    // started at T0, no turn, no lease write, no answer; beats every 5 min are not passed in at all
    const sign = latestSign([
      { at: T0, kind: 'declaration' },
      { at: T0, kind: 'start' },
      { at: null, kind: 'turn row' },
      { at: null, kind: 'lease write' },
      { at: null, kind: 'master answer' },
    ]);
    expect(sign?.kind).toBe('declaration');
    expect(
      silentRunVerdict({ now: at(SUSPECT_AFTER_MS), lastSignAt: sign?.at ?? T0, suspectedAt: null }),
    ).toEqual({ act: 'suspect' });
  });

  it('names the latest real sign, and a turn row after the start is it', () => {
    expect(
      latestSign([
        { at: T0, kind: 'start' },
        { at: at(20 * MIN), kind: 'turn row' },
        { at: at(10 * MIN), kind: 'lease write' },
      ]),
    ).toEqual({ at: at(20 * MIN), kind: 'turn row' });
    expect(latestSign([{ at: null, kind: 'turn row' }])).toBeNull();
  });
});
