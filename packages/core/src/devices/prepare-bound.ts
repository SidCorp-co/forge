/**
 * The bound a pool prepare answers within (ISS-1650). The box waits 15 s for a prepare
 * (`runner-transport` `CALL_DEADLINE`); a prepare that ran past it was read there as a bare timeout,
 * while core went on, held the job and built its brief for nobody. Core answers first: past this
 * bound the prepare is refused `POOL_PREPARE_OVER_BOUND`, naming each step's time, and the work still
 * running stops at its next step and gives back any hold it took.
 */

import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import type { RefusalError } from '../lib/refusal.js';
import {
  newStepClock,
  type StepClock,
  type StepTime,
  stepTimes,
  withStepClock,
} from '../lib/step-clock.js';
import { refuseDevice } from './refusals.js';

/** Under the box's 15 s wait, with room for the answer to reach it. */
export const PREPARE_BOUND_MS = 10_000;

/** How many steps a refusal names, the longest first. */
const NAMED_STEPS = 6;

const stepText = (s: StepTime) =>
  `${s.name} ${s.ms} ms${s.queries === null ? '' : `, ${s.queries} ${s.queries === 1 ? 'statement' : 'statements'}`}${s.running ? ', still running' : ''}`;

export function overBoundRefusal(jobId: string, clock: StepClock): RefusalError {
  const times = stepTimes(clock);
  logger.warn({ jobId, boundMs: clock.boundMs, steps: times }, 'pool prepare passed its bound');
  return refuseDevice(
    'POOL_PREPARE_OVER_BOUND',
    `job ${jobId} was not prepared within its ${clock.boundMs} ms bound, so it was not taken; ` +
      'any hold it took is given back when its running step ends. ' +
      `Slowest steps: ${times.slice(0, NAMED_STEPS).map(stepText).join('; ') || 'none started'}.`,
  );
}

/**
 * `work` run under the prepare bound: its answer where it ends in time, else the
 * `POOL_PREPARE_OVER_BOUND` refusal at the bound. Work answered so keeps running only to its next
 * step, which refuses it the same way.
 */
export async function withinPrepareBound<T>(
  jobId: string,
  work: (clock: StepClock) => Promise<T>,
): Promise<T> {
  const clock = newStepClock(env.POOL_PREPARE_BOUND_MS ?? PREPARE_BOUND_MS, (c) =>
    overBoundRefusal(jobId, c),
  );
  const running = withStepClock(clock, () => work(clock));
  // the work may end after the caller was answered; its end is then nobody's to read
  running.catch(() => {});
  let timer: NodeJS.Timeout | undefined;
  const bound = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(overBoundRefusal(jobId, clock)), clock.boundMs);
  });
  bound.catch(() => {});
  try {
    return await Promise.race([running, bound]);
  } finally {
    clearTimeout(timer);
  }
}
