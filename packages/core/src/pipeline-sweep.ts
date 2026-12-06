// The pipeline sweeper tick: every pass the work and execution kernels, the release domain and
// notifications run once a minute, each isolated so one that throws cannot starve the rest.

import { settleWatches } from './issues/index.js';
import { type LoopMonitorResult, runLoopMonitor } from './jobs/index.js';
import { reportFailure } from './lib/error-tracking.js';
import { logger } from './lib/logger.js';
import { type ReevaluateResult, reevaluateConditions } from './notifications/index.js';
import {
  alarmAgedHolds,
  alarmNeverClaimedDispatches,
  alarmOrphanedJobs,
  alarmPausedRunsWithQueuedWork,
  alarmRejectionStreaks,
  alarmStalledQueuedJobs,
  alarmZombieSessions,
  type ConcludedRunReapResult,
  closeIdleChatSessions,
  detectOrphanedRunAssertions,
  detectOwedCloses,
  detectRetryRescueThresholds,
  detectStrandedIssues,
  type IdleChatCloseResult,
  type IdleIssuesResult,
  type Inv7AlarmResult,
  type IssueRunInvariantResult,
  type IssueRunReapResult,
  type JoblessRunReapResult,
  type OneShotRunReapResult,
  type OrphanedPauseResult,
  type OrphanReconcileResult,
  type RetryRescueAlertResult,
  reapConcludedRuns,
  reapJoblessRuns,
  reapOrphanedIssueRuns,
  reapOrphanedOneShotRuns,
  reapStaleReleaseBatchClaims,
  reconcileIdleIssues,
  recordQueueSnapshots,
  resumeOrphanedPauses,
  type StaleReleaseBatchClaimsResult,
  type StrandedIssuesResult,
  type ZombieSweepResult,
} from './pipeline/index.js';
import {
  type AutomaticReleaseSweepResult,
  readServedAncestry,
  type ServedAncestryPassResult,
  sweepAutomaticReleases,
  weighPostDeployWindows,
} from './release-batch/index.js';

export interface SweepResult {
  durationMs: number;
  /** ISS-449 — the primary closed-loop pass (reaps). */
  loop: LoopMonitorResult;
  /** Demoted alarm passes (loop-miss counts, no writes). */
  zombieSessions: ZombieSweepResult;
  orphanedJobs: OrphanReconcileResult;
  neverClaimedDispatches: OrphanReconcileResult;
  orphanedOneShotRuns: OneShotRunReapResult;
  /** Chat sessions closed after CHAT_IDLE_CLOSE_MS of quiet (reaps). */
  idleChatSessions: IdleChatCloseResult;
  /** ISS-461 — issue runs closed because their backing issue is terminal (reaps). */
  orphanedIssueRuns: IssueRunReapResult;
  concludedRuns: ConcludedRunReapResult;
  joblessRuns: JoblessRunReapResult;
  /** RFC 0002 INV-7 — holds that outlived their threshold (alarm only). */
  agedHolds: Inv7AlarmResult;
  stalledQueuedJobs: Inv7AlarmResult;
  /** ISS-879 — steps queued behind a run that is paused (alarm only). */
  pausedRunsWithQueuedWork: Inv7AlarmResult;
  /** Runs at or past `noProgressRounds` in CONSECUTIVE review rejections (alarm only). */
  rejectionStreaks: Inv7AlarmResult;
  /** ISS-764 — batch release claims orphaned by a terminal run (claim-subscriber backstop). */
  staleReleaseBatchClaims: StaleReleaseBatchClaimsResult;
  releaseSweep: AutomaticReleaseSweepResult;
  servedAncestry: ServedAncestryPassResult;
  /** ISS-1050 — issues asserting work in progress with no live run behind them (report only). */
  orphanedRunAssertions: IssueRunInvariantResult;
  /** ISS-1122 — non-terminal issues with nothing working them, named on the row itself. */
  idleIssues: IdleIssuesResult;
  /** ISS-762 — issues parked on a decision or a resource, surfaced to project admins. */
  strandedIssues: StrandedIssuesResult;
  owedCloses: StrandedIssuesResult;
  orphanedPauses: OrphanedPauseResult;
  retryRescueThresholds: RetryRescueAlertResult;
  /** ISS-1063 — conditions re-derived: resolved, inhibited children released, stale pending dropped. */
  reevaluated: ReevaluateResult;
  queueSnapshots: number;
}

export async function runPipelineSweep(now: Date = new Date()): Promise<SweepResult> {
  const t0 = Date.now();

  const errors: Array<{ pass: string; err: unknown }> = [];
  const runPass = async <T>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (err) {
      errors.push({ pass: name, err });
      logger.error(
        { err, pass: name },
        `pipeline-sweeper: pass '${name}' threw (isolated — remaining passes still run)`,
      );
      reportFailure(err, { tags: { area: 'pipeline-sweeper', sweep_pass: name } });
      return undefined;
    }
  };

  const loop = await runPass('loopMonitor', () => runLoopMonitor(now));
  const zombieSessions = await runPass('alarmZombieSessions', () => alarmZombieSessions(now));
  const orphanedJobs = await runPass('alarmOrphanedJobs', () => alarmOrphanedJobs(now));
  const neverClaimedDispatches = await runPass('alarmNeverClaimedDispatches', () =>
    alarmNeverClaimedDispatches(now),
  );
  const orphanedOneShotRuns = await runPass('reapOrphanedOneShotRuns', () =>
    reapOrphanedOneShotRuns(now),
  );
  const idleChatSessions = await runPass('closeIdleChatSessions', () => closeIdleChatSessions(now));
  const orphanedIssueRuns = await runPass('reapOrphanedIssueRuns', () =>
    reapOrphanedIssueRuns(now),
  );
  const concludedRuns = await runPass('reapConcludedRuns', () => reapConcludedRuns(now));
  const joblessRuns = await runPass('reapJoblessRuns', () => reapJoblessRuns(now));
  const agedHolds = await runPass('alarmAgedHolds', () => alarmAgedHolds(now));
  const stalledQueuedJobs = await runPass('alarmStalledQueuedJobs', () =>
    alarmStalledQueuedJobs(now),
  );
  const pausedRunsWithQueuedWork = await runPass('alarmPausedRunsWithQueuedWork', () =>
    alarmPausedRunsWithQueuedWork(now),
  );
  const orphanedPauses = await runPass('resumeOrphanedPauses', () => resumeOrphanedPauses());
  const rejectionStreaks = await runPass('alarmRejectionStreaks', () => alarmRejectionStreaks());

  // a live criterion is a watch (ISS-1638): each reads its source and writes its one outcome
  await runPass('settleIssueWatches', () => settleWatches(now));
  // ten minutes after a ship: health, smoke and Sentry; a break files its urgent hotfix (ISS-1638)
  await runPass('weighPostDeployWindows', () => weighPostDeployWindows(now));
  const staleReleaseBatchClaims = await runPass('reapStaleReleaseBatchClaims', () =>
    reapStaleReleaseBatchClaims(),
  );
  const releaseSweep = await runPass('releaseSweep', () => sweepAutomaticReleases(now));
  // after the release sweep, which may already have asked the host and left its answers in the process
  const servedAncestry = await runPass('servedAncestry', () => readServedAncestry());
  const orphanedRunAssertions = await runPass('detectOrphanedRunAssertions', () =>
    detectOrphanedRunAssertions(now),
  );
  const idleIssues = await runPass('reconcileIdleIssues', () => reconcileIdleIssues(now));
  const strandedIssues = await runPass('detectStrandedIssues', () => detectStrandedIssues(now));
  const owedCloses = await runPass('detectOwedCloses', () => detectOwedCloses(now));
  const retryRescueThresholds = await runPass('detectRetryRescueThresholds', () =>
    detectRetryRescueThresholds(now),
  );
  const reevaluated = await runPass('reevaluateConditions', () => reevaluateConditions(now));
  const queueSnapshots = await runPass('recordQueueSnapshots', () => recordQueueSnapshots());

  // If ANY pass failed, re-throw so pg-boss retries the (idempotent) tick. Every pass has already
  // RUN this tick before the failure surfaces, so a single buggy pass cannot starve the reapers.
  // Each error was logged + captured individually above; the first is re-thrown so its original
  // cause/message surfaces unchanged.
  if (errors.length > 0) {
    throw errors[0]?.err;
  }

  return {
    durationMs: Date.now() - t0,
    loop: loop as LoopMonitorResult,
    zombieSessions: zombieSessions as ZombieSweepResult,
    orphanedJobs: orphanedJobs as OrphanReconcileResult,
    neverClaimedDispatches: neverClaimedDispatches as OrphanReconcileResult,
    orphanedOneShotRuns: orphanedOneShotRuns as OneShotRunReapResult,
    idleChatSessions: idleChatSessions as IdleChatCloseResult,
    orphanedIssueRuns: orphanedIssueRuns as IssueRunReapResult,
    concludedRuns: concludedRuns as ConcludedRunReapResult,
    joblessRuns: joblessRuns as JoblessRunReapResult,
    agedHolds: agedHolds as Inv7AlarmResult,
    stalledQueuedJobs: stalledQueuedJobs as Inv7AlarmResult,
    pausedRunsWithQueuedWork: pausedRunsWithQueuedWork as Inv7AlarmResult,
    rejectionStreaks: rejectionStreaks as Inv7AlarmResult,
    staleReleaseBatchClaims: staleReleaseBatchClaims as StaleReleaseBatchClaimsResult,
    releaseSweep: releaseSweep as AutomaticReleaseSweepResult,
    servedAncestry: servedAncestry as ServedAncestryPassResult,
    orphanedRunAssertions: orphanedRunAssertions as IssueRunInvariantResult,
    idleIssues: idleIssues as IdleIssuesResult,
    strandedIssues: strandedIssues as StrandedIssuesResult,
    owedCloses: owedCloses as StrandedIssuesResult,
    orphanedPauses: orphanedPauses as OrphanedPauseResult,
    retryRescueThresholds: retryRescueThresholds as RetryRescueAlertResult,
    reevaluated: reevaluated as ReevaluateResult,
    queueSnapshots: queueSnapshots as number,
  };
}
