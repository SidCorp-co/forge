// The timed half of what the master's health asks of core (ISS-1639): tell the owner of the failures
// that have stood, close the empty runs a stand-down left, say the one token line of each
// finished day, and tell the owner each issue that sat a day (REQ-130). Each part is isolated, so one that throws never starves the others.

import { sweepMasterOutages, tellStandingMasterFailures } from './devices/index.js';
import { tellGateStallWeeks } from './gate-stall-week.js';
import { sweepIdleMasters } from './idle-master-sweep.js';
import { logger } from './lib/logger.js';
import { tellTokenDays } from './master-token-days.js';
import { ownerSummaryDue, tellOwnerSummaries } from './owner-summary-sweep.js';
import { reapStoodDownEmptyRuns } from './pipeline/index.js';
import { sweepAgentRuns, type Timer } from './schedules/index.js';
import { sweepSlotRefill } from './slot-refill-sweep.js';
import { tellStaleIssues } from './stale-owner-sweep.js';
import { retryLatePromises } from './support/index.js';
import { tellUnaskedPersonWaits } from './unasked-wait-owner-sweep.js';

export async function runMasterHealthSweep(now: Date = new Date()): Promise<{
  failuresTold: number;
  runsReaped: number;
  daysTold: number;
  stallWeeksTold: number;
  staleTold: number;
  unaskedTold: number;
  latePromisesTold: number;
  summariesTold: number;
  idleWoken: number;
  idleOwnersTold: number;
  slotRefillWoken: number;
  agentRunsAdjusted: number;
  outagesRaised: number;
  outagesRecovered: number;
}> {
  const part = async <T>(name: string, run: () => Promise<T>, none: T): Promise<T> => {
    try {
      return await run();
    } catch (err) {
      logger.error({ err, part: name }, 'master-health: a part of the sweep failed');
      return none;
    }
  };
  const idle = await part('idle-masters', () => sweepIdleMasters(now), {
    woken: 0,
    ownersTold: 0,
  });
  const refill = await part('slot-refill', () => sweepSlotRefill(now), { woken: 0 });
  const agentRuns = await part('agent-runs', () => sweepAgentRuns(now), {
    flagged: 0,
    stretched: 0,
    ended: 0,
    restored: 0,
  });
  const outages = await part('master-outages', () => sweepMasterOutages(now), {
    raised: 0,
    recovered: 0,
  });
  return {
    outagesRaised: outages.raised,
    outagesRecovered: outages.recovered,
    agentRunsAdjusted:
      agentRuns.flagged + agentRuns.stretched + agentRuns.ended + agentRuns.restored,
    slotRefillWoken: refill.woken,
    idleWoken: idle.woken,
    idleOwnersTold: idle.ownersTold,
    failuresTold: await part('tell-failures', () => tellStandingMasterFailures(now), 0),
    runsReaped: await part(
      'reap-stood-down',
      async () => (await reapStoodDownEmptyRuns(now)).reaped,
      0,
    ),
    daysTold: await part('token-days', () => tellTokenDays(now), 0),
    stallWeeksTold: await part('gate-stall-weeks', () => tellGateStallWeeks(now), 0),
    staleTold: await part('stale-issues', () => tellStaleIssues(now), 0),
    unaskedTold: await part('unasked-person-waits', () => tellUnaskedPersonWaits(now), 0),
    latePromisesTold: await part('late-promises', () => retryLatePromises(now), 0),
    summariesTold: await part(
      'owner-summary',
      async () => (ownerSummaryDue(now) ? tellOwnerSummaries(now) : 0),
      0,
    ),
  };
}

/** What a master's health asks of core each minute: failures told, empty runs closed, token lines said (ISS-1639). */
export const masterHealthTimer: Timer = {
  kind: 'cluster',
  name: 'master-health',
  cron: '* * * * *',
  run: async () => {
    const out = await runMasterHealthSweep();
    if (
      out.failuresTold +
        out.runsReaped +
        out.daysTold +
        out.stallWeeksTold +
        out.staleTold +
        out.unaskedTold +
        out.latePromisesTold +
        out.summariesTold +
        out.idleWoken +
        out.slotRefillWoken +
        out.idleOwnersTold +
        out.agentRunsAdjusted +
        out.outagesRaised +
        out.outagesRecovered >
      0
    )
      logger.info(out, 'master-health: sweep');
  },
};
