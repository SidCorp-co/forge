import { describe, expect, it } from 'vitest';
import { SUSPECT_AFTER_MS, SUSPECT_ANSWER_MS, silentRunVerdict } from './silent-run-verdict.js';

const T0 = new Date('2026-12-24T00:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const MIN = 60_000;

describe('silentRunVerdict (ISS-2136)', () => {
  // criterion 1: a killed declared run (its last sign is its death) is flagged within 50 min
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

  // criterion 3: a quiet but writing run stays unflagged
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
    // the answer lands after the mark: clear, then 45 quiet minutes are owed again before a new mark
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
