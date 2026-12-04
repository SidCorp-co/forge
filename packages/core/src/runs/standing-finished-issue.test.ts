// @direct-test-of packages/core/src/runs/standing-stuck.ts
// ISS-1587 (FB-931): a run whose issue has landed, or reads awaiting_release or closed, has nothing
// left to do on the box, so it is not read stuck and the stall alarm built on that reading stays quiet.
import { ISSUE_RESOLVED_STATUSES } from '@forge/contracts/issue-machine';
import { describe, expect, it } from 'vitest';
import { stuckOf } from './standing-stuck.js';
import type { Derived, RunFacts, StandingContext } from './standing-types.js';

const now = new Date('2026-12-04T12:00:00Z');
const minutes = (n: number) => new Date(now.getTime() + n * 60_000);
const ctx = {
  now,
  viewer: null,
  slots: null,
  queuedGates: new Map(),
  stuckAfterMs: 3 * 60_000,
  silenceReapMs: 10 * 60_000,
} as unknown as StandingContext;
const running = { state: 'running', outcome: null } as unknown as Derived;

const runOn = (over: Partial<RunFacts>): RunFacts =>
  ({
    run: {
      id: 'run-1',
      rawLane: 'run_session',
      status: 'running',
      startedAt: minutes(-60),
      updatedAt: minutes(-60),
      pauseReason: null,
      releaseVersion: null,
      declarationRefusal: null,
      review: null,
    },
    issue: { key: 'ISS-7', id: 'i7', title: 't', status: 'in_progress' },
    issues: ['ISS-7'],
    statuses: { 'ISS-7': 'in_progress' },
    landedAt: {},
    session: {
      id: 's1',
      status: 'running',
      runtimeState: null,
      lastHeartbeatAt: minutes(-60),
      startedAt: minutes(-60),
      createdAt: minutes(-60),
      device: { id: 'box-1', name: 'box' },
      name: 'build ISS-7',
    },
    job: null,
    ledger: null,
    workState: null,
    fleetKeys: [],
    liveJobs: 0,
    deployLocks: [],
    lockRefusals: [],
    ...over,
  }) as unknown as RunFacts;

describe('a run whose issue is done is not stuck', () => {
  it('a silent run on an issue still in progress reads stuck (the control)', () => {
    expect(stuckOf(runOn({}), ctx, running)?.rule).toBe('silent');
  });

  it.each(ISSUE_RESOLVED_STATUSES)('reads none for an issue at %s', (status) => {
    expect(stuckOf(runOn({ statuses: { 'ISS-7': status } }), ctx, running)).toBeNull();
  });

  it('reads none for an issue with a recorded merge', () => {
    expect(stuckOf(runOn({ landedAt: { 'ISS-7': minutes(-30) } }), ctx, running)).toBeNull();
  });

  it('reads stuck while any carried issue is still unfinished', () => {
    const f = runOn({
      issues: ['ISS-7', 'ISS-8'],
      statuses: { 'ISS-7': 'closed', 'ISS-8': 'in_progress' },
    });
    expect(stuckOf(f, ctx, running)?.rule).toBe('silent');
  });
});
