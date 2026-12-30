// ISS-1117 — an issue at `awaiting_release` is cut into a release without a person cutting it, on
// a project whose production deploys `on-land` with a resolvable release gate, and whose waiting
// issue has every numbered acceptance criterion earned where the project earns them
// (`criteria-basis.ts`): at what production serves, or at its landing where a promotion stands
// between. Where `release.approval.required` is set a person still approves the cut release before
// production; the sweep only chooses what it carries. Precedent: `runs-concluded.ts`'s own-tick noticing. The manual
// doors (`collectReleaseBlockers`, `forge advance`) are untouched; this only filters the
// unattended path. ISS-1215: every way it declines a waiting row is a hold record on that row
// (`release-batch/hold.ts`), never on the log alone — a row owing its agent a shipped-in record
// (`shipped-in.ts`) included. ISS-1126: what is eligible is cut only when the first of the project's
// release triggers is met, and only whole outcomes (`release-cutoff.ts`), never once per recording.
// ISS-2088: a project whose releases wait on a person's approval is swept too, whatever deploys its
// production, once its landed work has waited past the ask's threshold with no request open: the cut
// is made and its approval asked in one act (`approval-ask.ts`), and production waits on the person.

import type { ReleaseHoldOwer } from '@forge/contracts/releases';
import {
  type IssueCriteriaReport,
  landingsNotHeldOf,
  unearnedCriteriaReports,
} from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { isRefusal } from '../lib/refusal.js';
import { gateOf, readGateProfile } from '../project-config/index.js';
import { cutWaitingRelease, loadCreatedBy } from '../schedules/index.js';
import {
  approvalDue,
  raiseReleaseApproval,
  raiseUnaskedApprovals,
  readyToAsk,
  returnedHold,
} from './approval-ask.js';
import { CLOSED_RECORDED_HOLD, closedRecordedOf } from './closed-recorded.js';
import { type CriteriaBasis, criteriaBasisOf, landingCriteriaReports } from './criteria-basis.js';
import { criteriaHold, landingCriteriaHold, type ServedRecords } from './criteria-hold-words.js';
import { draftedVersion } from './draft-version.js';
import { heldIssues, readEndedRunHolds } from './ended-claims.js';
import { resolveReleaseGate } from './gate.js';
import {
  clearProjectReleaseHolds,
  clearReleaseHolds,
  clearStaleReleaseHolds,
  criteriaUnreadableHold,
  cutFailedHold,
  cutoffPendingHold,
  gateUnreadableHold,
  heldFromUnattendedCut,
  NO_ACTOR_HOLD,
  noReleaseGateHold,
  outcomeIncompleteHold,
  queuedBehindHold,
  type ReleaseHold,
  refusalHold,
  releaseHoldsOf,
  runtimeUnroutedHold,
  targetUndeclaredHold,
  writeReleaseHolds,
} from './hold.js';
import { landingNotHeldHold } from './landing-not-held-hold.js';
import { bareIssuesOf, noCriteriaHold } from './no-criteria-hold.js';
import { keepingPersonWait, personWaitsOf } from './person-wait.js';
import { productionDeploysOnLand } from './production-trigger.js';
import { waitingIssueIds } from './queries.js';
import {
  carriedBy,
  decideCutoff,
  readCutoff,
  readOutcomes,
  soonestPending,
} from './release-cutoff.js';
import { candidateProjectIds } from './release-sweep-candidates.js';
import {
  reportClaimedFailure,
  reportEndedRunHolds,
  reportHeldBack,
  reportUncorroborated,
} from './release-sweep-report.js';
import { readWeighingNow } from './runtime-weighing.js';
import { readServingNow } from './serving-reading.js';
import { shippedInHold, shippedInOwed } from './shipped-in.js';
import { shippedReleaseRuns } from './shipped-releases.js';
import { headCarriesHeldHold, readSweepRange } from './sweep-head.js';
import { clearAnsweredQuestionHolds, clearStaleRefusalHolds } from './unclosed-hold.js';

export interface AutomaticReleaseSweepResult {
  /** How many projects had at least one issue cut this tick. */
  projectsCut: number;
  /** How many issues were claimed into an automatic release this tick. */
  issuesCut: number;
  /** How many waiting issues were left alone this tick for an unearned criterion. */
  issuesExcluded: number;
  /** How many waiting issues had a hold written or replaced this tick, for any reason. */
  holdsWritten: number;
  /** How many waiting issues owe their agent a record of the earlier release that shipped them. */
  shippedInOwed: number;
  /** How many gate issues a release run that ended still claims, so no roster carries them (ISS-961). */
  endedRunClaims: number;
  /** How many eligible issues wait because the head production builds carries a held one (ISS-968). */
  issuesWaiting: number;
  /** How many earned issues wait for a release trigger, or for the rest of an outcome (ISS-1126). */
  issuesBatching: number;
  approvalsRaised: number;
}

interface HoldWrite {
  projectId: string;
  issueIds: string[];
  holdFor: (issueId: string) => ReleaseHold;
  now: Date;
  result: AutomaticReleaseSweepResult;
}

async function hold(write: HoldWrite): Promise<void> {
  const tally = await writeReleaseHolds(write);
  write.result.holdsWritten += tally.written;
  if (tally.written > 0) {
    logger.info(
      { projectId: write.projectId, written: tally.written, unchanged: tally.unchanged },
      'release-sweep: the reason these issues are held is recorded on each of them',
    );
  }
}

/** One reason recorded alike on every row named. */
async function holdAlike(write: Omit<HoldWrite, 'holdFor'>, reason: ReleaseHold): Promise<void> {
  await hold({ ...write, holdFor: () => reason });
}

/**
 * Each held row's criteria hold — or, where nothing can read what the project serves, the one
 * project-level reason, recorded alike (ISS-1346). A project whose production declares no source
 * probe is weighed on its agent's release record instead (ISS-900): each row is held on its own
 * criteria, naming the live release to judge on, or, with none recorded, the record to make.
 */
async function holdOnCriteria(
  write: Omit<HoldWrite, 'holdFor'>,
  heldById: ReadonlyMap<string, IssueCriteriaReport>,
): Promise<void> {
  const first = heldById.values().next().value;
  const serving = first?.serving;
  if (serving?.kind !== 'undeclared' || first?.released) {
    const owes = await holdOwer(write.projectId);
    const records = await servedRecords(write.projectId);
    await hold({
      ...write,
      holdFor: (id) => criteriaHold(heldById.get(id) as IssueCriteriaReport, owes, records),
    });
    return;
  }
  await holdAlike(write, runtimeUnroutedHold(serving.missing, serving.route));
}

/**
 * What a criteria hold names beside its report (ISS-997): the releases that say what production
 * serves, and the release drafted to carry what waits. A draft whose version cannot be decided is
 * named as the next release cut with it, never a guess at its number.
 */
async function servedRecords(projectId: string): Promise<ServedRecords> {
  const releases = await shippedReleaseRuns(projectId);
  try {
    return { releases, draft: await draftedVersion(projectId) };
  } catch (err) {
    logger.warn({ err, projectId }, 'release-sweep: the drafted version could not be read');
    return { releases, draft: null };
  }
}

/**
 * Who clears what a waiting row is held for (REQ-79 r6 BC-17): a person on a strict project, the
 * project's master on every other, as `questions/owed.ts:decisionOwedBy` reads the same profile.
 */
async function holdOwer(projectId: string): Promise<ReleaseHoldOwer> {
  return (await readGateProfile(projectId)) === 'strict' ? 'human' : 'agent';
}

/** The gate, or the hold every waiting row gets because there is none to read. */
async function readGate(
  projectId: string,
): Promise<{ ok: true } | { ok: false; hold: ReleaseHold }> {
  try {
    const gate = await resolveReleaseGate(projectId);
    if (gate) return { ok: true };
    return { ok: false, hold: noReleaseGateHold(await holdOwer(projectId)) };
  } catch (err) {
    if (isRefusal(err, 'RELEASE_TARGET_UNDECLARED')) {
      return { ok: false, hold: targetUndeclaredHold(err.refusals[0]?.detail ?? '') };
    }
    logger.error({ err, projectId }, 'release-sweep: the release gate could not be read');
    return {
      ok: false,
      hold: gateUnreadableHold(err instanceof Error ? err.message : String(err)),
    };
  }
}

/**
 * The criteria reports, or a hold naming why the verdicts could not be read.
 *
 * One reading of what the project is serving is taken here and shared by every waiting issue: they
 * are one project's rows weighed against one answer about that project, at one moment (ISS-1286).
 * `readServingNow` answers rather than throwing for a host that will not talk — an unreachable
 * probe is a reading this gate has, not a criteria read that failed — so only a tracker or database
 * failure reaches the catch below. The weighing beside it (ISS-1368) answers a repository that will
 * not talk the same way, as a reason kept on each pair it could not read.
 */
async function readCriteria(
  projectId: string,
  waiting: string[],
): Promise<{ ok: true; value: IssueCriteriaReport[] } | { ok: false; hold: ReleaseHold }> {
  try {
    const serving = await readServingNow(projectId);
    const weighing = await readWeighingNow(projectId, serving, waiting);
    return { ok: true, value: await unearnedCriteriaReports(waiting, serving, weighing) };
  } catch (err) {
    logger.error({ err, projectId }, 'release-sweep: the criteria could not be read');
    return {
      ok: false,
      hold: criteriaUnreadableHold(err instanceof Error ? err.message : String(err)),
    };
  }
}

type Base = Omit<HoldWrite, 'holdFor' | 'issueIds'>;

/**
 * The waiting rows the automatic release may carry, every other one held on why. Weighed where the
 * project's criteria are earned (`criteria-basis.ts`): at what production serves, or, where a
 * promotion stands between, at each row's landing. Null where nothing is eligible.
 */
async function weighWaiting(
  projectId: string,
  waiting: string[],
  base: Base,
): Promise<string[] | null> {
  // gate `release_criteria` (REQ-76 BC-7): where the profile has it advise or off, an unearned
  // criterion holds nothing back; the release names it as a warning (`criteria-hold.ts`)
  if ((await gateOf(projectId, 'release_criteria')).mode !== 'enforce') return waiting;
  let basis: CriteriaBasis;
  try {
    basis = await criteriaBasisOf(projectId);
  } catch (err) {
    basis = { kind: 'unread', why: err instanceof Error ? err.message : String(err) };
  }
  if (basis.kind === 'unread') {
    await holdAlike({ ...base, issueIds: waiting }, criteriaUnreadableHold(basis.why));
    return null;
  }
  let excluded: string[];
  if (basis.kind === 'landing') {
    const landing = basis;
    let reports: Awaited<ReturnType<typeof landingCriteriaReports>>;
    try {
      reports = await landingCriteriaReports(projectId, waiting);
    } catch (err) {
      logger.error({ err, projectId }, 'release-sweep: the criteria could not be read');
      const why = err instanceof Error ? err.message : String(err);
      await holdAlike({ ...base, issueIds: waiting }, criteriaUnreadableHold(why));
      return null;
    }
    const held = new Map(reports.filter((r) => r.unearned.length > 0).map((r) => [r.issueId, r]));
    excluded = [...held.keys()];
    if (excluded.length > 0) {
      const owes = await holdOwer(projectId);
      await hold({
        ...base,
        issueIds: excluded,
        holdFor: (id) =>
          landingCriteriaHold(held.get(id) as (typeof reports)[number], landing, owes),
      });
    }
  } else {
    const reports = await readCriteria(projectId, waiting);
    if (!reports.ok) {
      await holdAlike({ ...base, issueIds: waiting }, reports.hold);
      return null;
    }
    reportUncorroborated(projectId, reports.value);
    const held = reports.value.filter((r) => r.unearned.length > 0);
    const heldById = new Map(held.map((r) => [r.issueId, r]));
    excluded = [...heldById.keys()];
    if (held.length > 0) {
      reportHeldBack(projectId, held);
      await holdOnCriteria({ ...base, issueIds: excluded }, heldById);
    }
  }
  base.result.issuesExcluded += excluded.length;
  const eligible = waiting.filter((id) => !excluded.includes(id));
  if (eligible.length === 0) {
    logger.info(
      { projectId, excluded: excluded.length },
      'release-sweep: nothing eligible this tick — every waiting issue still owes a judging run ' +
        'on a criterion named above',
    );
    return null;
  }
  return eligible;
}

/**
 * Whether the cut waits because the head production builds already carries a gate issue held outside
 * its roster (ISS-968): a cut then aborts at its range report, so each issue it would have carried is
 * held naming that issue, once while the wait stands. A landing nobody could place is named and the
 * cut goes on: the range check reads it again at the run's report.
 */
async function waitsOnCarried(projectId: string, eligible: string[], base: Base): Promise<boolean> {
  const range = await readSweepRange(projectId, eligible);
  if (range.carried.length === 0 || !range.head || 'why' in range.head) {
    if (range.unchecked.length > 0) {
      logger.warn(
        { projectId, unchecked: range.unchecked },
        'release-sweep: cutting with gate issues outside the roster nobody could place under the head',
      );
    }
    return false;
  }
  const holds = await releaseHoldsOf(range.carried.map((i) => i.id));
  const reason = headCarriesHeldHold({
    projectId,
    head: range.head,
    carried: range.carried,
    holds,
    owes: await holdOwer(projectId),
  });
  await holdAlike({ ...base, issueIds: eligible }, reason);
  base.result.issuesWaiting += eligible.length;
  return true;
}

/**
 * The eligible rows a cut carries now (ISS-1126, REQ-71 BC-13/14), or null where it waits: each row
 * of an outcome another issue still owes is held naming that issue, and where no release trigger is
 * met yet, every row an eligible outcome carries is held naming the trigger pending and when it ends.
 */
async function cutoffRoster(
  projectId: string,
  eligible: string[],
  base: Base,
  approvalOverdue: boolean,
): Promise<string[] | null> {
  const outcomes = await readOutcomes(projectId, eligible);
  const short = [...outcomes.incomplete.keys()];
  if (short.length > 0) {
    await hold({
      ...base,
      issueIds: short,
      holdFor: (id) => outcomeIncompleteHold(outcomes.incomplete.get(id) ?? []),
    });
  }
  const carried = carriedBy(outcomes.items, eligible);
  const { cutoff, from } = await readCutoff(projectId);
  if (approvalOverdue && from === 'default') {
    base.result.issuesBatching += short.length;
    return carried;
  }
  const decision = decideCutoff(cutoff, outcomes.items, base.now);
  if (decision.cut) {
    base.result.issuesBatching += short.length;
    logger.info(
      { projectId, trigger: decision.by, carried: carried.length, incomplete: short.length },
      `release-sweep: the ${decision.by} trigger is met (${decision.says})`,
    );
    return carried;
  }
  const reason = cutoffPendingHold({
    projectId,
    pending: decision.pending,
    soonest: soonestPending(decision.pending),
    from,
  });
  await holdAlike({ ...base, issueIds: carried }, reason);
  base.result.issuesBatching += short.length + carried.length;
  return null;
}

async function sweepProject(
  projectId: string,
  result: AutomaticReleaseSweepResult,
  now: Date,
): Promise<void> {
  const onLand = await productionDeploysOnLand(projectId);
  const due = await approvalDue(projectId, now);
  if (!onLand && !due?.overdue && !due?.returned) {
    await clearProjectReleaseHolds(projectId);
    return;
  }

  // A gate issue an ended release still claims is in no roster below: it is named here, and the cut
  // is refused naming the act that frees it (`blockers.ts`, RELEASE_HELD_BY_ENDED_RUN), never cut
  // around (ISS-961).
  const ended = await readEndedRunHolds(projectId);
  result.endedRunClaims += heldIssues(ended).length;
  reportEndedRunHolds(projectId, ended);

  const owner = (await loadCreatedBy(projectId)) ?? null;
  // First, a row whose landing an earlier release may already have shipped is its agent's to settle
  // (ISS-774): it is held naming the act, never closed here, and no cut is opened that would find
  // nothing of it new. A row a person owes is then not weighed at all; its abort hold stands.
  const waitingAll = await waitingIssueIds(projectId);
  const recorded = await closedRecordedOf(waitingAll);
  for (const id of recorded)
    await hold({ projectId, now, result, issueIds: [id], holdFor: () => CLOSED_RECORDED_HOLD });
  const gate = waitingAll.filter((id) => !recorded.has(id));
  const owed = await shippedInOwed(projectId, gate);
  result.shippedInOwed += owed.size;
  // a finish's refusal that was an open question ends with it: the row is weighed again below
  await clearAnsweredQuestionHolds(gate);
  await clearStaleRefusalHolds(gate);
  const blocked = await heldFromUnattendedCut(gate.filter((id) => !owed.has(id)));
  const base = { projectId, now, result };
  const waits = await personWaitsOf([...owed.keys()]);
  for (const [id, o] of owed) {
    const holdFor = () => keepingPersonWait(shippedInHold(o), waits.get(id));
    await hold({ ...base, issueIds: [id], holdFor });
  }
  const unowed = gate.filter((id) => !owed.has(id) && !blocked.has(id));
  // a row whose only landing is a commit its repository answered it does not hold is drafted into
  // no release, which could never ship it: held naming the route instead (ISS-1340)
  const notHeld = await landingsNotHeldOf(unowed);
  for (const [id, n] of notHeld)
    await hold({ ...base, issueIds: [id], holdFor: () => landingNotHeldHold(n) });
  // a change rated high waited for its green cleanup before it landed (REQ-79 r4 BC-5,
  // `issues/merge-check.ts`): production deploys on land here, so no row waits on one now
  const drafted = unowed.filter((id) => !notHeld.has(id));
  // a row with no live criterion is closed by no release (CLOSE_NO_CRITERIA, ISS-1989): held naming
  // the route, once while it stands bare, instead of a draft forming around it each tick
  const bare = await bareIssuesOf(drafted);
  for (const [id, key] of bare)
    await hold({ ...base, issueIds: [id], holdFor: () => noCriteriaHold(id, key) });
  const waiting = drafted.filter((id) => !bare.has(id));
  if (waiting.length === 0) return;
  if (due?.returned) {
    await holdAlike({ ...base, issueIds: waiting }, returnedHold(due.returned));
    return;
  }

  const releaseGate = await readGate(projectId);
  if (!releaseGate.ok) {
    await holdAlike({ ...base, issueIds: waiting }, releaseGate.hold);
    return;
  }

  const earned = await weighWaiting(projectId, waiting, base);
  if (!earned) return;
  const eligible = await cutoffRoster(projectId, earned, base, due?.overdue === true);
  if (!eligible || eligible.length === 0) return;
  const excluded = waiting.length - eligible.length;

  if (!owner) {
    logger.error(
      { projectId },
      'release-sweep: no project owner to act as this tick — skipping, will try again next tick',
    );
    await holdAlike({ ...base, issueIds: eligible }, NO_ACTOR_HOLD);
    return;
  }

  if (await waitsOnCarried(projectId, eligible, base)) return;
  const ask = due?.overdue ? await readyToAsk(projectId, eligible, now) : null;
  if (ask && !ask.ok) {
    await holdAlike({ ...base, issueIds: eligible }, ask.hold);
    return;
  }

  // the owner only acts for the cut: nobody pressed it, and the release reads so (ISS-1153)
  const outcome = await cutWaitingRelease({
    projectId,
    userId: owner,
    cutAs: 'automatic',
    issueIds: eligible,
  });
  // One release carries at most the oldest RELEASE_ROSTER_LIMIT; the rest were never sent.
  const named = new Set(outcome.named);
  const behind = eligible.filter((id) => !named.has(id));
  await holdAlike({ ...base, issueIds: behind }, queuedBehindHold(outcome.named.length));
  if (outcome.status === 'success') {
    result.projectsCut += 1;
    result.issuesCut += outcome.named.length;
    await clearReleaseHolds(outcome.named);
    if (ask && outcome.runId) {
      const asked = { projectId, runId: outcome.runId, userId: owner, evidence: ask.evidence };
      if (await raiseReleaseApproval(asked)) result.approvalsRaised += 1;
    }
    logger.info(
      { projectId, cut: outcome.named.length, behind: behind.length, excluded },
      `release-sweep: ${outcome.output}`,
    );
    return;
  }
  const reasons = outcome.reasons ?? [outcome.error ?? outcome.output];
  if (outcome.status === 'failed') {
    logger.error({ projectId, err: outcome.error }, `release-sweep: ${outcome.output}`);
    const message = outcome.error ?? outcome.output;
    const claimed = await reportClaimedFailure(outcome.named, owner, message);
    const untouched = outcome.named.filter((id) => !claimed.includes(id));
    await holdAlike({ ...base, issueIds: untouched }, cutFailedHold(reasons));
    return;
  }
  logger.info({ projectId }, `release-sweep: ${outcome.output}`);
  const refused = refusalHold(outcome.code ?? 'RELEASE_CUT_REFUSED', reasons);
  await holdAlike({ ...base, issueIds: outcome.named }, refused);
}

export async function sweepAutomaticReleases(
  now: Date = new Date(),
): Promise<AutomaticReleaseSweepResult> {
  const result: AutomaticReleaseSweepResult = {
    projectsCut: 0,
    issuesCut: 0,
    issuesExcluded: 0,
    holdsWritten: 0,
    shippedInOwed: 0,
    endedRunClaims: 0,
    issuesWaiting: 0,
    issuesBatching: 0,
    approvalsRaised: 0,
  };
  await clearStaleReleaseHolds();
  const projectIds = await candidateProjectIds(now);
  for (const projectId of projectIds) {
    try {
      await sweepProject(projectId, result, now);
    } catch (err) {
      logger.error(
        { err, projectId },
        'release-sweep: pass failed for this project — continuing with the rest',
      );
    }
  }
  result.approvalsRaised += await raiseUnaskedApprovals(now);
  return result;
}
