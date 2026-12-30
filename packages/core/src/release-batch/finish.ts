// The two ends of a release run, the only writers that end the release step: finish is the agent's
// record of the release under the version the batch was cut with, closes every claimed issue and
// completes the run; abort cancels it and closes no issue. Both hand the claims to
// `releasing-recovery.ts`. Forge reads no probe, deployment record or provider report to close, and
// replays no kept probe (owner ruling 2026-11-01, `release-is-the-agents-record`).

import type { ActorAgency } from '@forge/contracts/permissions';
import type { ReleaseVersionCarrier } from '@forge/contracts/releases';
import { eq } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { issues, type PipelineRunStatus, pipelineRuns } from '../db/schema.js';
import type { TransitionActor } from '../issues/index.js';
import {
  cancelConcludedRun,
  closeRunIfOneShot,
  readDeployHolds,
  resolveDeployGate,
  stampReleaseShipped,
  writeRunMetadata,
} from '../pipeline/index.js';
import {
  type AbortBlocker,
  abortedError,
  batchAborted,
  closedBeforeAbort,
  settleAbortStamp,
  stampAbort,
} from './abort-stamp.js';
import { recordCarried, refuseContradiction } from './carried.js';
import { type ClaimedRow, closeRoster, type RosterCloseResult } from './close-roster.js';
import {
  abortBlockedHold,
  heldFromUnattendedCut,
  type ReleaseHold,
  standingHolds,
  writeReleaseHolds,
} from './hold.js';
import { keepingPersonWait } from './person-wait.js';
import { RECORDED_VERIFICATION } from './recorded.js';
import { refuseRelease } from './refuse.js';
import { refuseAbortWhileParked } from './release-park.js';
import {
  type RecoverStrandedReleasingResult,
  recoverStrandedReleasing,
} from './releasing-recovery.js';
import { holdResidue, markRefused, markResidue } from './residue.js';
import {
  type AbortShippedOutcome,
  claimMarkedLate,
  settleAbortedShipped,
} from './shipped-in-runs.js';
import { lockRunVersions } from './version-store.js';

type FinishReleaseBatchResult = RosterCloseResult;

interface FinishReleaseBatchOptions {
  /** Called once the release is recorded on the agent's finish, before the first issue closes. */
  onRecorded?: (() => Promise<void>) | undefined;
  /** Called with the roster's outcome before the claims are released, so it outlives them. */
  onRosterClosed?: ((result: FinishReleaseBatchResult) => Promise<void>) | undefined;
  /**
   * Run inside each closing write's own transaction, before it writes; throws to stop the close
   * where it stands. It holds the run row, so a takeover waits until that write has committed.
   */
  fence?: ((tx: Tx) => Promise<void>) | undefined;
  /**
   * Called with the outcome before the run goes terminal. The run's close cascade ends the
   * release job's own session, so anything that must be written about this finish is written here.
   */
  onClosed?: ((result: FinishReleaseBatchResult) => Promise<void>) | undefined;
}

type ReleaseRunRow = {
  projectId: string;
  metadata: unknown;
  status: PipelineRunStatus;
  releaseVersion: string | null;
};

/** The run a finish is about, or `undefined` when there is no row under that id. */
export async function readReleaseRun(runId: string): Promise<ReleaseRunRow | undefined> {
  const [run] = await db
    .select({
      projectId: pipelineRuns.projectId,
      metadata: pipelineRuns.metadata,
      status: pipelineRuns.status,
      releaseVersion: pipelineRuns.releaseVersion,
    })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1);
  return run;
}

/** Every refusal a finish can decide from the database alone. Nothing here makes an outbound request. */
export async function assertFinishable(runId: string, run: ReleaseRunRow): Promise<void> {
  if (batchAborted(run)) throw await abortedError(runId);
  // A release closes its roster claiming a ship; without a version nothing can name WHICH release
  // carried these issues, so it is refused by name. `createReleaseBatch` cuts the number in the
  // transaction that inserts the row, so a row reaching here without one was not opened by it.
  if (!run.releaseVersion) {
    throw refuseRelease(
      'RELEASE_VERSION_MISSING',
      `Release run ${runId} carries no version on its row, so it has no identity and nothing afterwards could name which release carried these issues. A release is given its version at the instant it is cut, so a run without one was never cut as a release. Abort this run and cut a new release.`,
    );
  }
}

/**
 * The agent's finish is the release's record under the version the batch was cut with (owner
 * 2026-11-01): the run is stamped `recorded` before any issue closes. Nothing is read to prove it.
 */
async function recordBeforeClose(
  runId: string,
  run: ReleaseRunRow,
  options: FinishReleaseBatchOptions,
): Promise<void> {
  await assertFinishable(runId, run);
  await options.onRecorded?.();
  await writeRunMetadata(runId, { merge: { verification: RECORDED_VERIFICATION }, touch: false });
}

/** What the run's ship says where its finish closed none of its roster (`metadata.awaiting`). */
export const AWAITING_VERDICTS = 'awaiting live verdicts';

/** Why a deploy this run dispatched did not come up, or null where none failed. */
async function failedDeployOf(runId: string): Promise<string | null> {
  const holds = await readDeployHolds(runId);
  const gate = resolveDeployGate(holds);
  if (gate.verdict !== 'failed') return null;
  return gate.detail;
}

export async function finishReleaseBatch(
  runId: string,
  actor: TransitionActor,
  options: FinishReleaseBatchOptions = {},
): Promise<FinishReleaseBatchResult> {
  const run = await readReleaseRun(runId);

  const claimed: ClaimedRow[] = await db
    .select({
      id: issues.id,
      status: issues.status,
      reopenCount: issues.reopenCount,
      projectId: issues.projectId,
    })
    .from(issues)
    .where(eq(issues.releaseBatchRunId, runId));

  if (run?.status === 'completed' && claimed.length === 0) {
    const done = { closed: [], failed: [] };
    await options.onClosed?.(done);
    return done;
  }

  const { fence } = options;
  if (run) await recordBeforeClose(runId, run, options);

  const { closed, failed } = await closeRoster(claimed, runId, actor, fence);

  await options.onRosterClosed?.({ closed, failed });

  // A finish that closed none of its roster still shipped what it deployed: the agent recorded it
  // and its build is served, so it reads shipped with closed 0 and `awaiting live verdicts`, its
  // issues held at the gate as its residue until a record against the version closes them
  // (ISS-1586; ISS-811 read it `failed`). Only a deploy this run dispatched that did not come up
  // keeps it `failed`: there the served commit is not confirmed.
  const deployFailure =
    closed.length === 0 && claimed.length > 0 ? await failedDeployOf(runId) : null;
  const unshipped = deployFailure !== null;
  const awaitingVerdicts = claimed.length > 0 && closed.length === 0 && !unshipped;
  // what it could not close is the release's residue (`residue.ts`), closed into it by a later record
  await markResidue(
    runId,
    failed.map((f) => f.id),
  );
  await markRefused(runId, failed);

  // The ship, stamped on the release row itself. It is not read back off the run's status because
  // `cancelConcludedRun` flips a `completed` run to `cancelled`, and a release that shipped and was
  // aborted afterwards is still the one whose bytes are live. Stamped before the recovery below,
  // which reads it: a shipped run holds nothing, so an issue that did not close leaves the release
  // step unclaimed, where a person's cut can carry it.
  if (!unshipped) {
    if (fence) {
      await db.transaction(async (tx) => {
        await fence(tx);
        await stampReleaseShipped(runId, tx);
      });
    } else {
      await stampReleaseShipped(runId);
    }
  }

  await recoverStrandedReleasing(runId, {
    reason: 'the release finished but this issue could not be closed',
    actorUserId: actor.type === 'user' ? actor.id : undefined,
    comment: true,
    recordedLive: unshipped,
    fence,
  });
  await holdResidue(runId, run?.releaseVersion ?? null, failed, { shipped: !unshipped });
  // a landing this release holds whose mark came after its cut, so its roster never named it, is
  // recorded as shipped in this release by its finish (ISS-888)
  if (!unshipped) await claimMarkedLate(runId, actor);

  const result = { closed, failed };
  await options.onClosed?.(result);
  if (deployFailure) {
    await closeRunIfOneShot(runId, 'failed', {
      code: 'deploy_failed',
      detail: `the finish closed none of the ${claimed.length} rostered issues, and a deploy it dispatched did not come up: ${deployFailure}`,
    });
  } else {
    if (awaitingVerdicts) {
      await writeRunMetadata(runId, {
        merge: { awaiting: { reason: AWAITING_VERDICTS, issues: failed.map((f) => f.id) } },
        touch: false,
      });
    }
    await closeRunIfOneShot(runId, 'completed');
  }

  return result;
}

/** What the recovery did to the roster, and what the abort did to the run row. `alreadyClosed` is
 *  every roster issue closed when the abort ran, claimed or not (`closedBeforeAbort`). */
interface AbortReleaseBatchResult extends RecoverStrandedReleasingResult {
  /** Issues back at the gate and held there for the person the blocker names (`RELEASE_ABORT_BLOCKED`). */
  heldForPerson: string[];
  /** Issues an earlier release already shipped, recorded there on this abort's word (ISS-888). */
  shippedInRecorded: string[];
  /** Issues an earlier shipped release may hold, held for their agent's shipped-in record (ISS-888). */
  shippedInOwed: string[];
  /** The version the run was cut with, which its end names (ISS-1253); null on a run nothing versioned. */
  version: string | null;
  run: {
    status: PipelineRunStatus | null;
    wasAlreadyTerminal: boolean;
    cancelledFrom: PipelineRunStatus | null;
  };
}

/**
 * What an abort does with a roster whose run already promoted.
 *
 * `hold` is the default: the code is on production, and the roster stays held at
 * `awaiting_release` at its `release` step. `return-to-gate` is the operator's route to terminal for
 * a batch that promoted and cannot verify, putting the roster back where
 * `POST /release-records` closes it on the agent's record of the version it shipped, with an
 * account (ISS-1199, ISS-851).
 */
type PromotedRosterSettlement = 'hold' | 'return-to-gate';

interface AbortReleaseBatchOptions {
  promotedRoster?: PromotedRosterSettlement | undefined;
  blocker?: AbortBlocker | undefined;
  pushed?: boolean | undefined;
  /** What outside Forge carries this release's version (`carried.ts`); absent says nothing. */
  carried?: readonly ReleaseVersionCarrier[] | undefined;
  /** The earlier shipped release that already holds this roster, as the run read it with git. */
  shippedIn?: { version: string; evidence: string } | undefined;
  /** Who is aborting: an agent's abort of a run parked on its approval is refused (ISS-1253). */
  agency: ActorAgency;
}

export async function abortReleaseBatch(
  runId: string,
  reason: string,
  actorUserId: string,
  options: AbortReleaseBatchOptions,
): Promise<AbortReleaseBatchResult> {
  refuseContradiction(options.pushed, options.carried);
  await refuseAbortWhileParked(runId, options.agency);
  // First, so a finish sees the abort before the recovery and the cancel below (abort-stamp.ts).
  // What it says left the box is written under the version lock a re-cut decides under.
  const stampId = await db.transaction(async (tx) => {
    await lockRunVersions(tx, runId);
    const id = await stampAbort(
      runId,
      {
        reason,
        by: actorUserId,
        holdPromotedRoster: options.promotedRoster !== 'return-to-gate',
        blocker: options.blocker,
        pushed: options.pushed,
      },
      tx,
    );
    if (options.carried) await recordCarried(runId, options.carried, actorUserId, tx);
    return id;
  });
  const recovery = await recoverStrandedReleasing(runId, {
    reason: `batch release aborted: ${reason}`,
    actorUserId,
    comment: true,
    settlePromotedRoster: options.promotedRoster === 'return-to-gate',
  });
  const held = recovery.promoted && options.promotedRoster !== 'return-to-gate';
  const roster = held ? 'held' : 'released';
  const alreadyClosed = await closedBeforeAbort(runId, recovery.alreadyClosed);
  await settleAbortStamp(runId, stampId, { roster, closed: alreadyClosed });
  // a roster an earlier release already shipped is the agent's shipped-in record, recorded here where
  // the run named that release, and never a person's hold (ISS-888)
  const shipped = held
    ? { recorded: [], heldForAgent: [] }
    : await settleShipped(runId, recovery.claimsCleared, reason, actorUserId, options.shippedIn);
  const recorded = new Set(shipped.recorded);
  const heldForPerson =
    options.blocker?.owes === 'human' && !held
      ? await holdForPerson(
          runId,
          recovery.claimsCleared.filter((id) => !recorded.has(id)),
          shipped.heldForAgent,
          reason,
          options.blocker,
        )
      : [];

  await closeRunIfOneShot(runId, 'cancelled');

  const after = await cancelConcludedRun(runId);
  const [cut] = await db
    .select({ version: pipelineRuns.releaseVersion })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1);

  return {
    ...recovery,
    version: cut?.version ?? null,
    heldForPerson,
    shippedInRecorded: shipped.recorded,
    shippedInOwed: shipped.heldForAgent,
    alreadyClosed,
    run: {
      status: after.cancelled ? 'cancelled' : after.was,
      wasAlreadyTerminal: after.cancelled,
      cancelledFrom: after.cancelled ? after.was : null,
    },
  };
}

async function settleShipped(
  runId: string,
  issueIds: readonly string[],
  reason: string,
  userId: string,
  shippedIn: AbortReleaseBatchOptions['shippedIn'],
): Promise<AbortShippedOutcome> {
  const [run] = await db
    .select({ projectId: pipelineRuns.projectId, version: pipelineRuns.releaseVersion })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1);
  if (!run) return { recorded: [], heldForAgent: [] };
  return settleAbortedShipped({
    projectId: run.projectId,
    runId,
    version: run.version,
    reason,
    issueIds,
    shippedIn,
    userId,
  });
}

/**
 * The roster an abort put back at the gate, held there for the person its blocker names, so no
 * unattended cut opens the same batch on the same refusal (ISS-234: three cuts in six minutes, two
 * versions burned). Written after the recovery: the hold is guarded on the row waiting unclaimed.
 */
async function holdForPerson(
  runId: string,
  issueIds: readonly string[],
  heldForAgent: readonly string[],
  reason: string,
  blocker: AbortBlocker,
): Promise<string[]> {
  const [run] = await db
    .select({ projectId: pipelineRuns.projectId, version: pipelineRuns.releaseVersion })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1);
  if (!run || issueIds.length === 0) return [];
  const hold = abortBlockedHold({
    projectId: run.projectId,
    version: run.version,
    reason,
    waitingFor: blocker.waitingFor,
  });
  const agentHolds = await standingHolds(heldForAgent);
  const now = new Date();
  await writeReleaseHolds({ projectId: run.projectId, issueIds, holdFor: () => hold, now });
  await writeReleaseHolds({
    projectId: run.projectId,
    issueIds: heldForAgent.filter((id) => agentHolds.has(id)),
    holdFor: (id) => keepingPersonWait(agentHolds.get(id) as ReleaseHold, hold),
    now: new Date(now.getTime() + 1),
  });
  const forAgent = new Set(heldForAgent);
  return [...(await heldFromUnattendedCut(issueIds.filter((id) => !forAgent.has(id))))];
}
