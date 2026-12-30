import type { RunFacts } from '@forge/contracts/run-verdict';
import { describe, expect, it } from 'vitest';
import {
  latestSign,
  noticeTarget,
  SUSPECT_AFTER_MS,
  SUSPECT_ANSWER_MS,
  signOfRow,
  silentRunVerdict,
  workSignOf,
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

describe('latestSign: a box beat is no sign of work (ISS-2136)', () => {
  it('a run that only beats for 45 minutes becomes a suspect', () => {
    const sign = latestSign([
      { at: T0, kind: 'declaration' },
      { at: T0, kind: 'start' },
      { at: null, kind: 'turn row' },
      { at: null, kind: 'lease write' },
      { at: null, kind: 'master answer' },
    ]);
    expect(sign?.kind).toBe('declaration');
    expect(
      silentRunVerdict({
        now: at(SUSPECT_AFTER_MS),
        lastSignAt: sign?.at ?? T0,
        suspectedAt: null,
      }),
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

describe('signOfRow: a beat is no sign of work (ISS-2136 c1, c4)', () => {
  const row = (extra: Record<string, unknown>) => ({
    created_at: T0.toISOString(),
    started_at: T0.toISOString(),
    ...extra,
  });

  it('a run beaten every five minutes but with no turn, lease write or answer is a suspect at 45 minutes', () => {
    // the box beat it a minute ago; the row's heartbeat must not reach the clock
    const sign = signOfRow(row({ last_heartbeat_at: at(44 * MIN).toISOString() }));
    expect(sign).toEqual({ at: T0, kind: 'declaration' });
    expect(
      silentRunVerdict({ now: at(45 * MIN), lastSignAt: sign?.at ?? T0, suspectedAt: null }),
    ).toEqual({ act: 'suspect' });
  });

  it('a turn row, a lease write or the master answer keeps it unflagged', () => {
    for (const [col, kind] of [
      ['last_turn_at', 'turn row'],
      ['last_lease_at', 'lease write'],
      ['answered_at', 'master answer'],
    ] as const) {
      const sign = signOfRow(row({ [col]: at(40 * MIN).toISOString() }));
      expect(sign).toEqual({ at: at(40 * MIN), kind });
      expect(
        silentRunVerdict({ now: at(60 * MIN), lastSignAt: sign?.at ?? T0, suspectedAt: null }),
      ).toEqual({ act: 'none' });
    }
  });
});

describe('a renewed lease is a sign of work (ISS-2136 c1)', () => {
  it('a run declared 50 minutes ago whose lease was renewed 5 minutes ago is no suspect', () => {
    const now = at(50 * MIN);
    const sign = signOfRow({
      created_at: T0.toISOString(),
      started_at: T0.toISOString(),
      last_renewal_at: at(45 * MIN).toISOString(),
    });
    expect(sign).toEqual({ at: at(45 * MIN), kind: 'lease renewal' });
    expect(silentRunVerdict({ now, lastSignAt: sign?.at ?? T0, suspectedAt: null })).toEqual({
      act: 'none',
    });
  });
});

describe('noticeTarget (ISS-2136 c3)', () => {
  it('goes to the declaring master, and falls back to the creator only where none is recorded', () => {
    expect(noticeTarget({ declaringMasterUserId: 'm', creatorUserId: 'c' })).toEqual({
      userId: 'm',
      fellBack: false,
    });
    expect(noticeTarget({ declaringMasterUserId: null, creatorUserId: 'c' })).toEqual({
      userId: 'c',
      fellBack: true,
    });
  });
});

describe('workSignOf: what the box read on its disk, never its process (ISS-2136 c1, c2, c4)', () => {
  const now = at(100 * MIN);
  const facts = {
    issueKeys: ['ISS-1'],
    parkedOnHuman: false,
    master: 'alive',
    liveMasterInProject: true,
    thisBoot: true,
    bootEnded: false,
    bound: true,
    process: 'none',
    ledgerDead: false,
    host: 'alive',
    hostEnded: null,
    ended: false,
    declaredAgoMs: 80 * MIN,
    checkoutGone: null,
    hasSession: true,
    activity: null,
    sessionOverForMs: null,
    subagent: { kind: 'no_turn_end', silentMs: 80 * MIN },
    transcript: { kind: 'none' },
    releaseDecided: false,
    releaseRefused: false,
    close: null,
  } as const satisfies RunFacts;

  it('reads no sign from a host and a subagent read alive alone', () => {
    expect(workSignOf(facts, now)).toBeNull();
  });

  it('names the newest of a commit, a checkout write and a transcript write', () => {
    expect(
      workSignOf({ ...facts, worktree: { commitAgoMs: 10 * MIN, changedAgoMs: 20 * MIN } }, now),
    ).toEqual({ at: at(90 * MIN), kind: 'commit' });
    expect(
      workSignOf(
        {
          ...facts,
          worktree: { commitAgoMs: 30 * MIN, changedAgoMs: 4 * MIN },
          transcript: { kind: 'written', agoMs: 6 * MIN },
        },
        now,
      ),
    ).toEqual({ at: at(96 * MIN), kind: 'checkout write' });
    expect(workSignOf({ ...facts, transcript: { kind: 'written', agoMs: MIN } }, now)?.kind).toBe(
      'transcript write',
    );
  });

  it('a recorded commit is the sign the clock reads, so a run that only commits is never flagged', () => {
    const sign = signOfRow({
      created_at: T0.toISOString(),
      work_at: at(40 * MIN).toISOString(),
      work_kind: 'commit',
    });
    expect(sign).toEqual({ at: at(40 * MIN), kind: 'commit' });
    expect(
      silentRunVerdict({ now: at(60 * MIN), lastSignAt: sign?.at ?? T0, suspectedAt: null }),
    ).toEqual({ act: 'none' });
  });
});
