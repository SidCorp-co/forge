// The timed half of what the master's health asks of core (ISS-1639): tell the owner of the failures
// that have stood, close the empty runs a stand-down left, and say the one token line of each
// finished day. Each part is isolated, so one that throws never starves the others.

import { tellStandingMasterFailures } from './devices/index.js';
import { logger } from './lib/logger.js';
import { markTokenDayTold, tokenDayLine, untoldTokenDays } from './masters/token-meter.js';
import { emitNotification } from './notifications/index.js';
import { reapStoodDownEmptyRuns } from './pipeline/index.js';
import { projectCreatorOf } from './projects/index.js';
import type { Timer } from './schedules/index.js';

/** Tell the owner each finished day's line once: the notice carries a key, so a repeat is held back. */
export async function tellTokenDays(now: Date = new Date()): Promise<number> {
  let told = 0;
  for (const day of await untoldTokenDays(now)) {
    const owner = await projectCreatorOf(day.projectId);
    if (owner) {
      const line = tokenDayLine(day);
      await emitNotification({
        userId: owner,
        projectId: day.projectId,
        type: 'ops_alert',
        severity: day.wasted > 0 ? 'warning' : 'info',
        title: line.title,
        body: line.body,
        dedupeKey: `master-tokens:${day.projectId}:${day.day}`,
      });
      told += 1;
    }
    await markTokenDayTold(day.projectId, day.day);
  }
  return told;
}

export async function runMasterHealthSweep(
  now: Date = new Date(),
): Promise<{ failuresTold: number; runsReaped: number; daysTold: number }> {
  const part = async <T>(name: string, run: () => Promise<T>, none: T): Promise<T> => {
    try {
      return await run();
    } catch (err) {
      logger.error({ err, part: name }, 'master-health: a part of the sweep failed');
      return none;
    }
  };
  return {
    failuresTold: await part('tell-failures', () => tellStandingMasterFailures(now), 0),
    runsReaped: await part(
      'reap-stood-down',
      async () => (await reapStoodDownEmptyRuns(now)).reaped,
      0,
    ),
    daysTold: await part('token-days', () => tellTokenDays(now), 0),
  };
}

/** What a master's health asks of core each minute: failures told, empty runs closed, token lines said (ISS-1639). */
export const masterHealthTimer: Timer = {
  kind: 'cluster',
  name: 'master-health',
  cron: '* * * * *',
  run: async () => {
    const out = await runMasterHealthSweep();
    if (out.failuresTold + out.runsReaped + out.daysTold > 0)
      logger.info(out, 'master-health: sweep');
  },
};
