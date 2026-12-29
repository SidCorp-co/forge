import { describe, expect, it } from 'vitest';
import { absenceTriggerOf, placementTriggerOf } from './master-outage.js';

describe('ISS-2259: when a master that is not serving is an outage', () => {
  it.each([
    [
      '15 minutes of failures with no work is not yet one',
      { attempts: 2, failingMinutes: 15.9, claimable: false },
      null,
    ],
    [
      '16 minutes of failures is, work or no work',
      { attempts: 2, failingMinutes: 16, claimable: false },
      'placement_failing',
    ],
    ['two failures with work are not', { attempts: 2, failingMinutes: 3, claimable: true }, null],
    [
      'the third failure with work is',
      { attempts: 3, failingMinutes: 3, claimable: true },
      'failures_with_work',
    ],
    [
      'the third failure with no work is not',
      { attempts: 3, failingMinutes: 3, claimable: false },
      null,
    ],
  ] as const)('%s', (_, facts, want) => {
    expect(placementTriggerOf(facts)).toBe(want);
  });

  it.each([
    [
      'work and 14 minutes: not yet',
      { goneMinutes: 14, claimable: true, lastStatus: 'failed' },
      null,
    ],
    [
      'work and 15 minutes',
      { goneMinutes: 15, claimable: true, lastStatus: 'failed' },
      'no_master_with_work',
    ],
    [
      'no work, 61 minutes, ended failed',
      { goneMinutes: 61, claimable: false, lastStatus: 'failed' },
      'master_gone',
    ],
    [
      'no work, 59 minutes: not yet',
      { goneMinutes: 59, claimable: false, lastStatus: 'failed' },
      null,
    ],
    [
      'an idle retirement core chose, with no work, is deliberate',
      {
        goneMinutes: 600,
        claimable: false,
        lastStatus: 'completed',
        lastDetail: 'idle, children done',
      },
      null,
    ],
    [
      'c46: a pane that went with nothing owed is an outage after an hour',
      {
        goneMinutes: 61,
        claimable: false,
        lastStatus: 'completed',
        lastDetail: 'terminal session vanished',
      },
      'master_gone',
    ],
    [
      'FB-1735: one that ended over a board only Forge-watched holds keep is not',
      {
        goneMinutes: 125,
        claimable: false,
        lastStatus: 'completed',
        lastDetail: 'terminal session vanished',
        quietlyHeld: true,
      },
      null,
    ],
    [
      'a hold does not cover a master that failed',
      { goneMinutes: 61, claimable: false, lastStatus: 'failed', quietlyHeld: true },
      'master_gone',
    ],
    [
      'a retirement with work waiting is not deliberate',
      { goneMinutes: 61, claimable: true, lastStatus: 'completed' },
      'no_master_with_work',
    ],
  ] as const)('%s', (_, facts, want) => {
    expect(absenceTriggerOf(facts)).toBe(want);
  });
});
