/**
 * A bound on work made of named steps, and what each step took (ISS-1650). The work runs inside a
 * clock; each step it names is timed, sent as a part of the request's `Server-Timing`
 * (`db/query-timing.ts:withQueryLeg`), and refused at its start once the bound has passed, so work
 * whose caller was already answered stops at its next step instead of finishing for nobody.
 * Outside a clock a step only runs.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { currentQueryTiming, type QueryTiming, withQueryLeg } from '../db/query-timing.js';

interface StepEntry {
  startedAt: number;
  endedAt: number;
  open: number;
}

export interface StepClock {
  readonly boundMs: number;
  readonly startedAt: number;
  readonly steps: Map<string, StepEntry>;
  readonly timing: QueryTiming | undefined;
  /** The error a step past the bound throws, naming every step's time so far. */
  readonly overBound: (clock: StepClock) => Error;
}

/** One step's time: the wall time from its first start to its last end, or to now while it runs. */
export interface StepTime {
  name: string;
  ms: number;
  /** The statements it sent, counted to it and no inner step; null outside a timed request. */
  queries: number | null;
  running: boolean;
}

const clocks = new AsyncLocalStorage<StepClock>();

export function newStepClock(boundMs: number, overBound: (clock: StepClock) => Error): StepClock {
  return {
    boundMs,
    startedAt: performance.now(),
    steps: new Map(),
    timing: currentQueryTiming(),
    overBound,
  };
}

export const withStepClock = <T>(clock: StepClock, fn: () => Promise<T>): Promise<T> =>
  clocks.run(clock, fn);

export const boundPassed = (clock: StepClock, now = performance.now()): boolean =>
  now - clock.startedAt >= clock.boundMs;

/** Runs `fn` as the step `name` of the clock it runs inside, refused at its start past the bound. */
export async function timedStep<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const clock = clocks.getStore();
  if (!clock) return fn();
  if (boundPassed(clock)) throw clock.overBound(clock);
  const now = performance.now();
  const entry = clock.steps.get(name) ?? { startedAt: now, endedAt: now, open: 0 };
  clock.steps.set(name, entry);
  entry.open += 1;
  try {
    return await withQueryLeg(name, fn);
  } finally {
    entry.open -= 1;
    entry.endedAt = performance.now();
  }
}

/** Every step's time so far, the longest first. */
export function stepTimes(clock: StepClock, now = performance.now()): StepTime[] {
  return [...clock.steps]
    .map(([name, e]) => ({
      name,
      ms: Math.round((e.open > 0 ? now : e.endedAt) - e.startedAt),
      queries: clock.timing?.legs.get(name)?.queries ?? null,
      running: e.open > 0,
    }))
    .sort((a, b) => b.ms - a.ms || a.name.localeCompare(b.name));
}
