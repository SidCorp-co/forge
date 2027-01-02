// @direct-test-of packages/core/src/runs/standing-live.ts
import { describe, expect, it } from 'vitest';
import { runStandingOf } from './standing.js';
import type { RunFacts, StandingContext } from './standing-types.js';

// ISS-2283 c6 (J-1207f, forge-dev 0.4.0-dev.1207): runs/standing listed 9 queued steward jobs (release
// checks, a triage) waiting on "Master: dispatch it" with 1 of 4 slots free; no master door starts one.

const now = new Date('2027-01-02T14:01:00Z');
const minutes = (n: number) => new Date(now.getTime() + n * 60_000);

const ctx = (slots: { inUse: number; max: number } | null) =>
  ({
    now,
    viewer: null,
    slots,
    queuedGates: new Map(),
    stuckAfterMs: 3 * 60_000,
    silenceReapMs: 10 * 60_000,
  }) as unknown as StandingContext;

/** The act a wait names; a gate wait names none. */
const actOf = (w: ReturnType<typeof runStandingOf>['waitingOn']) => ('act' in w ? w.act : null);

function queued(type: string): RunFacts {
  return {
    run: {
      id: 'run-q',
      projectId: 'p',
      rawLane: 'run_session',
      status: 'running',
      startedAt: minutes(-10),
      finishedAt: null,
      updatedAt: minutes(-10),
      currentStep: null,
      openPhase: undefined,
      pauseReason: null,
      releaseVersion: null,
      boxRunId: null,
      declarationRefusal: null,
    },
    issue: null,
    issues: [],
    work: [],
    statuses: {},
    openingStatuses: {},
    endStatuses: {},
    landedAt: {},
    workState: null,
    session: null,
    job: {
      id: 'job-q',
      type,
      status: 'queued',
      heldBy: null,
      heldAt: null,
      hold: null,
      required: {},
      retryAfterAt: null,
      failureReason: null,
      queuedAt: minutes(-10),
      dispatchedAt: null,
      ackedAt: null,
      finishedAt: null,
      device: null,
      agentSessionId: null,
      sessionBeat: null,
      sessionFailureReason: null,
      sessionFailureDetail: null,
      sessionStatus: null,
      sessionRuntimeState: null,
      sessionStartedAt: null,
      sessionUpdatedAt: null,
      sessionCreatedAt: null,
      sessionDispatchedAt: null,
      sessionKind: null,
    },
    liveJobs: 0,
    lastBeatAt: null,
    ledger: null,
    fleetKeys: [],
    deployLocks: [],
    lockRefusals: [],
    question: null,
    approval: null,
    releaseAttempt: null,
    runFlip: null,
    sessionFlip: null,
    master: null,
    pass: null,
    attempt: null,
  } as unknown as RunFacts;
}

describe('a queued steward job names what starts it, never the master', () => {
  it('waits on the machine and the next free job pane while slots are free', () => {
    const s = runStandingOf(queued('steward'), ctx({ inUse: 3, max: 4 }));
    expect(s.state).toBe('queued');
    expect(s.waitingOn.kind).toBe('machine');
    expect(actOf(s.waitingOn)).toBe('start it on the next free job pane');
    expect(s.waitingOn.rule).toContain('no master door starts it');
    expect(JSON.stringify(s.waitingOn)).not.toContain('dispatch it');
  });

  it('names the full slots, still on the machine, where none is free', () => {
    const s = runStandingOf(queued('steward'), ctx({ inUse: 4, max: 4 }));
    expect(s.waitingOn.kind).toBe('machine');
    expect(actOf(s.waitingOn)).toBe('no free slot (4 of 4 in use)');
  });

  it('keeps the master for a queued job a master dispatches', () => {
    const s = runStandingOf(queued('drive'), ctx({ inUse: 1, max: 4 }));
    expect(s.waitingOn.kind).toBe('master');
    expect(actOf(s.waitingOn)).toBe('dispatch it');
  });
});
