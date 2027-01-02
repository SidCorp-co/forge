/**
 * A run session as core knows it: one box, one worktree, a GROUP of issues.
 *
 * Membership lives in `pipeline_runs.metadata` because `issue_id` is one column and a run
 * carries many. Under TWO keys: `runIssues` is what the run is still carrying, which
 * `releaseIssueLease` shrinks so `run-issue-return.ts` gives back only what a lost box owes;
 * `runGroup` is what it was opened over, which nothing rewrites (ISS-1273).
 *
 * It is no longer what says who HOLDS an issue (ISS-1109). No index can
 * constrain an array element, so nothing refused the second taker and every
 * reader wrote its own predicate; the lease is a row in `issue_leases` and
 * `issues/issue-lease.ts` is the only thing that writes or reads it.
 */

import {
  RUN_GIVEN_METADATA_KEY,
  RUN_GROUP_METADATA_KEY,
  RUN_ISSUE_STATUSES_METADATA_KEY,
  RUN_ISSUES_METADATA_KEY,
  RUN_REQUEST_METADATA_KEY,
  RUN_REQUIREMENT_METADATA_KEY,
  RUN_SESSION_KIND,
} from '@forge/contracts/agent-sessions';
import { scrubSecretsDeep } from '@forge/observability';
import { and, eq, notInArray, sql } from 'drizzle-orm';
import {
  insertSessionRow,
  liveMasterSessionId,
  pushProjectNow,
  settleHandBacks,
  transitionSessions,
} from '../agent-sessions/index.js';
import { db, type Tx } from '../db/client.js';
import { agentSessions, pipelineRuns, terminalAgentSessionStatuses } from '../db/schema.js';
import {
  type IssueLeaseRelease,
  refuseHeldTakeForSeqs,
  refuseLeaseHeldBeforeOpen,
  releaseClosedRunClaims,
  releaseIssueLeaseRow,
  restartStepsForNewRun,
  takeIssueLeases,
} from '../issues/index.js';
import { lockXact } from '../lib/advisory-lock.js';
import { logger } from '../lib/logger.js';
import {
  closeRunIfOneShot,
  closeRunIfOneShotInTx,
  insertOneShotRun,
  lockRunForClose,
  type OneShotRunSpec,
  type RunFailureCause,
  writeRunMetadata,
} from '../pipeline/index.js';
import { givenForRun, refuseRequirementDrift } from './dispatch-given.js';
import { type GateCondition, RUN_GATE_METADATA_KEY } from './gate-report.js';
import { projectAdmission, runnerNotAdmitted } from './pool-admission.js';
import { devicesPorts } from './ports.js';
import { canonicaliseIssueKeys, readIssueStatuses } from './run-issue-keys.js';
import { declaredRunName } from './run-name.js';
import { flagReportUnheld } from './run-report-unheld.js';
import { runSubject } from './run-request.js';
import {
  type BoxRunSession,
  declarationLockKey,
  promoteQueuedDeclaration,
  queueableRefusal,
  recordRefusedDeclaration,
} from './run-session-queued.js';
import { takeRunSlot } from './run-slots-read.js';
import { restartsSteps, takenBy } from './run-take.js';

/** The box's own run id for this dispatch, so the two records can be joined. */
export const BOX_RUN_ID_METADATA_KEY = 'boxRunId';

/**
 * The BOX's gate condition when the run opened — not this dispatch's own admission,
 * which a hook holding no control capability cannot attribute to a run (ISS-1192).
 */
export { RUN_GATE_METADATA_KEY } from './gate-report.js';

interface RunSession {
  sessionId: string;
  runId: string;
}

/**
 * Open the core-side record of a run session the box is about to spawn.
 */
/**
 * The session a device already has open for this box run, if it has one.
 */
async function openSessionForBoxRun(
  executor: Tx,
  args: {
    deviceId: string;
    boxRunId: string;
  },
): Promise<BoxRunSession | null> {
  const [row] = await executor
    .select({
      sessionId: agentSessions.id,
      runId: pipelineRuns.id,
      status: agentSessions.status,
    })
    .from(agentSessions)
    .innerJoin(pipelineRuns, eq(pipelineRuns.id, agentSessions.pipelineRunId))
    .where(
      and(
        eq(agentSessions.deviceId, args.deviceId),
        eq(agentSessions.kind, RUN_SESSION_KIND),
        notInArray(agentSessions.status, [...terminalAgentSessionStatuses]),
        sql`${pipelineRuns.metadata}->>${BOX_RUN_ID_METADATA_KEY} = ${args.boxRunId}`,
      ),
    )
    .limit(1);
  return row ? { sessionId: row.sessionId, runId: row.runId, status: row.status } : null;
}

/**
 * The refusals a run session's open would earn on its issues, asked before any run is declared: the
 * box's `run declare` asks this before it writes its row, and opens the session only after (ISS-1036),
 * so the one place a master can be told its dispatch cannot start is here, with the same function
 * the open calls. Nothing is written; it answers the declared issues' numbers, for the lend.
 */
export async function preflightRunSession(args: {
  deviceId: string;
  projectId: string;
  issueKeys: string[];
  requirement?: string;
  requirements?: string[];
  request?: string;
  runName?: string;
  role?: string;
}): Promise<number[]> {
  declaredRunName(args.runName);
  const subject = await runSubject(args);
  if (subject.request || subject.requirements.length > 0) return [];
  const canonical = await canonicaliseIssueKeys(args.projectId, args.issueKeys);
  const statuses = await readIssueStatuses(args.projectId, canonical.seqs);
  const taken = takenBy(canonical, statuses, args.role);
  const { deviceId, projectId, role } = args;
  await refuseHeldTakeForSeqs(projectId, taken.seqs, role);
  // the open refuses a builder on a drifted requirement (givenForRun); asked here so no row is written (FB-1931)
  if (restartsSteps(role)) await refuseRequirementDrift(db, projectId, taken.seqs);
  const masterSessionId = await liveMasterSessionId({ deviceId, projectId });
  const asked = { projectId, deviceId, masterSessionId, keys: taken.keys };
  await refuseLeaseHeldBeforeOpen(db, role ? { ...asked, role } : asked);
  return canonical.seqs;
}

export async function openRunSession(args: {
  deviceId: string;
  projectId: string;
  issueKeys: string[];
  name: string;
  runName?: string;
  boxRunId?: string;
  gate?: GateCondition;
  /** The role the run is dispatched as, where its box said: `qa` and `reviewer` judge, any other builds. */
  role?: string;
  /** The requirements the run works in place of any issue; `requirement` is an older box's one key (ISS-735, ISS-2094). */
  requirement?: string;
  requirements?: string[];
  request?: string;
}): Promise<RunSession> {
  if (args.boxRunId) {
    const existing = await openSessionForBoxRun(db, {
      deviceId: args.deviceId,
      boxRunId: args.boxRunId,
    });
    if (existing && existing.status !== 'queued') {
      logger.info(
        { ...existing, boxRunId: args.boxRunId, deviceId: args.deviceId },
        'run-session: this box run already has a session, answering with it rather than opening a second',
      );
      return { sessionId: existing.sessionId, runId: existing.runId };
    }
  }
  const runName = declaredRunName(args.runName);
  // After the replay, so a committed open whose reply was lost is answered, not orphaned.
  const admission = await projectAdmission({ projectId: args.projectId, deviceId: args.deviceId });
  if (!admission.admitted) {
    throw runnerNotAdmitted({
      reason: admission.reason,
      projectId: args.projectId,
      deviceId: args.deviceId,
    });
  }
  // a run works issues the policy says how to run; a project with none is refused here by
  // the same name the job claim uses, before any run, session or lease is written.
  await devicesPorts().requirePolicy(args.projectId);
  const { request, requirements } = await runSubject(args);
  // Core issues the owner edge. The box is authenticated as a device and says
  // which project it is running for; which master that is, core already knows.
  // No master registered yet leaves a root rather than a guess.
  const masterSessionId = await liveMasterSessionId({
    deviceId: args.deviceId,
    projectId: args.projectId,
  });
  if (!masterSessionId) {
    logger.warn(
      { deviceId: args.deviceId, projectId: args.projectId, name: args.name },
      'run-session: no live master registered for this device and project, so this run opens as a root',
    );
  }
  const canonical = await canonicaliseIssueKeys(args.projectId, args.issueKeys);
  // an unstarted issue a live blocks edge holds (ISSUE_BLOCKED) is refused as the job claim refuses it
  const boxRunId = args.boxRunId;
  const identity = {
    type: RUN_SESSION_KIND,
    deviceId: args.deviceId,
    ...(boxRunId ? { [BOX_RUN_ID_METADATA_KEY]: boxRunId } : {}),
  };
  // A refused take still leaves the box's run standing somewhere: queued behind its refusal.
  const queueIfRefused = async (err: unknown) => {
    const refusal = queueableRefusal(err);
    if (!boxRunId || !refusal) return;
    await recordRefusedDeclaration(
      {
        deviceId: args.deviceId,
        projectId: args.projectId,
        boxRunId,
        name: args.name,
        runName,
        keys: canonical.keys,
        masterSessionId,
        baseMetadata: identity,
      },
      refusal,
      (tx) => openSessionForBoxRun(tx, { deviceId: args.deviceId, boxRunId }),
    );
  };
  const openingStatuses = await readIssueStatuses(args.projectId, canonical.seqs);
  const taken = takenBy(canonical, openingStatuses, args.role);
  const takes = taken.keys.length > 0;
  if (takes) {
    try {
      await refuseHeldTakeForSeqs(args.projectId, taken.seqs, args.role);
    } catch (err) {
      await queueIfRefused(err);
      throw err;
    }
  }
  // what each issue is given as the run opens: read once here, never rewritten (REQ-1 BC-3, REQ-4 BC-12)
  const given = await givenForRun(db, args.projectId, canonical.seqs, taken.seqs, args.role);
  const metadata = {
    ...identity,
    // a run that takes nothing carries nothing, so a box lost under it hands nothing back
    [RUN_ISSUES_METADATA_KEY]: taken.keys,
    [RUN_GROUP_METADATA_KEY]: canonical.keys,
    [RUN_ISSUE_STATUSES_METADATA_KEY]: openingStatuses,
    [RUN_GIVEN_METADATA_KEY]: given,
    ...(args.gate ? { [RUN_GATE_METADATA_KEY]: args.gate } : {}),
    ...(args.role ? { role: args.role } : {}),
    ...(requirements.length > 0 ? { [RUN_REQUIREMENT_METADATA_KEY]: requirements } : {}),
    ...(request ? { [RUN_REQUEST_METADATA_KEY]: request } : {}),
  };
  const spec: OneShotRunSpec = { projectId: args.projectId, kind: 'system', metadata };
  const claimed = await db
    .transaction(async (tx) => {
      let queued: BoxRunSession | null = null;
      if (boxRunId) {
        await lockXact(tx, 'runSession', declarationLockKey(args.deviceId, boxRunId));
        const winner = await openSessionForBoxRun(tx, { deviceId: args.deviceId, boxRunId });
        if (winner && winner.status !== 'queued') return { existing: winner };
        queued = winner;
      }
      // under the box's slot lock (two opens cannot both take its last slot); a lent run says why
      const slot = await takeRunSlot(tx, args, canonical.seqs, metadata, args.role);
      if (queued) {
        await promoteQueuedDeclaration(tx, queued, slot.metadata);
        if (takes) {
          await takeIssueLeases(tx, {
            projectId: args.projectId,
            deviceId: args.deviceId,
            sessionId: queued.sessionId,
            runId: queued.runId,
            issueKeys: taken.keys,
          });
          if (restartsSteps(args.role)) await restartStepsForNewRun(tx, args.projectId, taken.seqs);
        }
        await pushProjectNow(tx, args.projectId, 'runs');
        return { opened: { sessionId: queued.sessionId, runId: queued.runId, ...slot.said } };
      }
      const run = await insertOneShotRun(tx, { ...spec, metadata: slot.metadata });
      const row = await insertSessionRow(tx, {
        projectId: args.projectId,
        deviceId: args.deviceId,
        pipelineRunId: run.id,
        title: `run: ${args.name}`,
        runName,
        kind: RUN_SESSION_KIND,
        parentSessionId: masterSessionId,
        status: 'running',
        startedAt: new Date(),
        lastHeartbeatAt: new Date(),
        metadata: { terminalName: args.name, deviceId: args.deviceId },
      });
      // Inside the transaction on purpose: a key somebody live already holds
      // rolls the run and the session back with it, so a refused open leaves a
      // box with nothing rather than with half a group.
      if (takes) {
        await takeIssueLeases(tx, {
          projectId: args.projectId,
          deviceId: args.deviceId,
          sessionId: row.id,
          runId: run.id,
          issueKeys: taken.keys,
        });
        if (restartsSteps(args.role)) await restartStepsForNewRun(tx, args.projectId, taken.seqs);
      }
      // no run move is written as it opens, so its project's pages are told here (REQ-15 BC-10)
      await pushProjectNow(tx, args.projectId, 'runs');
      return { opened: { sessionId: row.id, runId: run.id, ...slot.said } };
    })
    .catch(async (err: unknown) => {
      await queueIfRefused(err);
      throw err;
    });
  if (claimed.existing) {
    logger.info(
      { ...claimed.existing, boxRunId: args.boxRunId, deviceId: args.deviceId },
      'run-session: another request opened this box run while we were opening it, answering with theirs',
    );
    return { sessionId: claimed.existing.sessionId, runId: claimed.existing.runId };
  }
  const opened = claimed.opened;
  if (!opened)
    throw new Error('openRunSession: the claim returned neither a session nor an answer');
  devicesPorts().recordOrientationCarried({
    projectId: args.projectId,
    deviceId: args.deviceId,
    sessionId: opened.sessionId,
  });
  logger.info(
    {
      runSessionId: opened.sessionId,
      runId: opened.runId,
      boxRunId: args.boxRunId ?? null,
      deviceId: args.deviceId,
      issues: canonical.keys,
      takes,
    },
    'run-session: opened',
  );
  return opened;
}
/** Is this box's run session terminal, read from the authoritative row. */
export async function readRunSessionTerminal(args: {
  deviceId: string;
  sessionId: string;
}): Promise<boolean | null> {
  const [row] = await db
    .select({ status: agentSessions.status })
    .from(agentSessions)
    .where(
      and(
        eq(agentSessions.id, args.sessionId),
        eq(agentSessions.deviceId, args.deviceId),
        eq(agentSessions.kind, RUN_SESSION_KIND),
      ),
    );
  if (!row) return null;
  return (terminalAgentSessionStatuses as readonly string[]).includes(row.status);
}
/**
 * Give one issue's lease back, per ISSUE, per PROJECT and per RUN SESSION (ISS-752).
 *
 * Two writes, because there are two records: the lease row, which says who is
 * holding the issue, and the run's membership array, which says what this run
 * was carrying and is what `returnIssuesForRun` reads to give statuses back.
 * Dropping the key from membership without dropping the lease would leave the
 * issue held by a run that no longer claims it.
 *
 * The membership write reaches only the run whose lease row went. Every run on
 * the box carrying the key was stripped before, so an older run's close took the
 * key out of a newer run's list along with its lease (ISS-752).
 *
 * Total on purpose: a release that matched nothing, one that matched more than
 * it could identify, and one naming no run over a live run's lease are answers
 * rather than throws, and the route turns each into the refusal a box reads.
 */
export async function releaseIssueLease(args: {
  deviceId: string;
  issueKey: string;
  projectId?: string | null;
  sessionId?: string | null;
}): Promise<IssueLeaseRelease> {
  // One transaction, because they are two halves of one act. With the lease
  // dropped and committed on its own, a replacement open on this same device
  // can take the lease back before the UPDATE below runs — and that UPDATE
  // would then strip membership from the NEW run while leaving its lease
  // standing. The run then holds an issue that `returnIssuesForRun` will not
  // give back when the box dies.
  return await db.transaction(async (tx) => {
    const outcome = await releaseIssueLeaseRow(tx, args);
    if (!outcome.released) return outcome;
    await writeRunMetadata(
      outcome.runId,
      {
        value: sql`jsonb_set(
          COALESCE(${pipelineRuns.metadata}, '{}'::jsonb),
          ARRAY[${RUN_ISSUES_METADATA_KEY}],
          COALESCE(
            (SELECT jsonb_agg(k)
               FROM jsonb_array_elements_text(
                 COALESCE(${pipelineRuns.metadata} -> ${RUN_ISSUES_METADATA_KEY}, '[]'::jsonb)
               ) AS k
              WHERE k <> ${args.issueKey}),
            '[]'::jsonb))`,
        when: sql`${pipelineRuns.metadata} -> ${RUN_ISSUES_METADATA_KEY} @> to_jsonb(${args.issueKey}::text)`,
        touch: false,
      },
      tx,
    );
    return outcome;
  });
}
/** How a box says a run session ended, and whether the work came back. */
type RunSessionOutcome = 'ended' | 'killed_idle' | 'died';

const FAILING_OUTCOMES: readonly RunSessionOutcome[] = ['died'];

interface ClosedRunSession {
  alreadyTerminal: boolean;
  returned: string[];
  /** The issues whose claim the close gave back, held by an id the box named (`claimHolders`). */
  claimsReleased: string[];
  reportUnheld: string[];
}

/** A close over a session already terminal: its flip handed the issues back, and a one-shot run it
 *  failed is closed here if the first close did not get that far. */
async function finishFailedClose(
  runId: string | null,
  failing: boolean,
  cause: RunFailureCause,
): Promise<string[]> {
  if (failing && runId) await closeRunIfOneShot(runId, 'failed', cause);
  return [];
}

/** Why a run fails when its run session ends on a failing outcome. */
function runSessionCause(args: {
  sessionId: string;
  outcome: RunSessionOutcome;
  detail?: string;
}): RunFailureCause {
  const said = args.detail ? `: ${args.detail}` : ', and the box gave no detail';
  return {
    code: 'agent_exited_without_result',
    detail: `its run session ${args.sessionId} ended \`${args.outcome}\`${said}`,
  };
}

/**
 * Record that a run session ended. Once the flip commits, it hands back what it left `in_progress`
 * and answers those keys; a run closed as finished (`ended`) gives back only its lease (FB-1554).
 */
export async function closeRunSession(input: {
  deviceId: string;
  sessionId: string;
  outcome: RunSessionOutcome;
  detail?: string;
  /** The ids the run's issue claims were taken under, read off its tree by the box (ISS-737). */
  claimHolders?: readonly string[];
}): Promise<ClosedRunSession | null> {
  const [row] = await db
    .select({
      status: agentSessions.status,
      runId: agentSessions.pipelineRunId,
      projectId: agentSessions.projectId,
    })
    .from(agentSessions)
    .where(
      and(
        eq(agentSessions.id, input.sessionId),
        eq(agentSessions.deviceId, input.deviceId),
        eq(agentSessions.kind, RUN_SESSION_KIND),
      ),
    );
  if (!row) return null;
  const named =
    input.detail !== undefined && row.projectId
      ? await devicesPorts().maskHandedSecrets(row.projectId, input.detail)
      : input.detail;
  const args = named === undefined ? input : { ...input, detail: scrubSecretsDeep(named) };
  const failing = FAILING_OUTCOMES.includes(args.outcome);
  const handBackScope = args.outcome === 'ended' ? 'lease' : 'status';
  const cause = runSessionCause(args);
  // Only a close that ended the run gives its claims back: a run that died or was ended idle may
  // be one whose work a person has to see, and the plugin's own `--stopped` is how that is said.
  const releaseClaims = async (): Promise<string[]> =>
    args.outcome === 'ended' && row.projectId && args.claimHolders?.length
      ? db.transaction((tx) =>
          releaseClosedRunClaims(tx, {
            projectId: row.projectId as string,
            deviceId: args.deviceId,
            runId: row.runId,
            holders: args.claimHolders ?? [],
            at: new Date(),
          }),
        )
      : [];
  const reportUnheld = () => flagReportUnheld(row, args.detail);
  if ((terminalAgentSessionStatuses as readonly string[]).includes(row.status)) {
    const returned = await finishFailedClose(row.runId, failing, cause);
    const claimsReleased = await releaseClaims();
    return { alreadyTerminal: true, returned, claimsReleased, reportUnheld: await reportUnheld() };
  }

  // The run is locked first and closed with the session's flip, in one transaction (ISS-219).
  const closed = await db.transaction(async (tx) => {
    if (row.runId) await lockRunForClose(tx, row.runId);
    const flip = await transitionSessions(
      tx,
      {
        to: failing ? 'failed' : 'completed',
        set: {
          failureReason: failing ? 'agent_exited_without_result' : null,
          failureDetail: args.detail ?? null,
          updatedAt: new Date(),
        },
        where: and(eq(agentSessions.id, args.sessionId), eq(agentSessions.status, row.status)),
        reason: `run_session_${args.outcome}`,
        actor: { type: 'system' },
        source: 'run-session-close',
      },
      { handBack: 'caller', handBackScope },
    );
    if (flip.rows.length > 0 && row.runId) {
      await closeRunIfOneShotInTx(tx, row.runId, failing ? 'failed' : 'completed', cause);
    }
    return flip;
  });
  if (closed.rows.length === 0) {
    const returned = await finishFailedClose(row.runId, failing, cause);
    const claimsReleased = await releaseClaims();
    return { alreadyTerminal: true, returned, claimsReleased, reportUnheld: await reportUnheld() };
  }

  // The close has committed, so the hand-back it owes is done now and its keys answered.
  const returned = await settleHandBacks(
    closed.owedHandBacks,
    `its run session ended (run_session_${args.outcome})`,
    handBackScope,
  );
  const claimsReleased = await releaseClaims();
  logger.info(
    { runSessionId: args.sessionId, outcome: args.outcome, claimsReleased },
    'run-session: closed by the box',
  );
  return { alreadyTerminal: false, returned, claimsReleased, reportUnheld: await reportUnheld() };
}
