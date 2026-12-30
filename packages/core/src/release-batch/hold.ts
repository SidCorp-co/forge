/**
 * ISS-1215 — why the automatic release is not taking an issue, kept as a record on the issue.
 *
 * Where production deploys `on-land`, `awaiting_release` is a transit state that
 * `release-batch/release-sweep.ts` moves a row out of, so every way that sweep declines a row is a
 * `release_holds` row: a held issue must not read like one nobody looked at. This module is the
 * table's one writer.
 */

import type { ReleaseHoldOwer, ReleaseHoldView } from '@forge/contracts/releases';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { memoizedPerId } from '../db/read-memo.js';
import { issues } from '../db/schema.js';
import { releaseHolds } from '../db/schema-release-ledger.js';
import { sqlTimestamp } from '../db/sql-timestamp.js';
import { waitingForReleaseSql } from '../issues/index.js';
import { logger } from '../lib/logger.js';
import { emitEvent } from '../outbox/index.js';

/** What holds a row back, as the sweep decided it. */
export interface ReleaseHold {
  /** The code an operator already knows the reason under, or one of this module's own. */
  readonly code: string;
  readonly reason: string;
  readonly owes: ReleaseHoldOwer;
  readonly waitingFor: string;
  /** A criteria hold's unearned criteria, by number: what the steward's output check names (REQ-48 BC-6). */
  readonly criteria?: readonly number[];
}

/**
 * The same reason with the moment a probe was read taken out of it. The host and the commit are
 * what the hold SAYS; the clock value beside them moves every tick while the answer stands still,
 * and a reason compared with it would be a new hold every minute for as long as a row is held.
 * So a stored reason keeps the timestamp of the reading that wrote it (ISS-1215, ISS-1286).
 */
function withoutReadingTimes(text: string): string {
  return text.replace(/read at \d{4}-\d{2}-\d{2}T[\d:.]+Z/g, 'read at a moment');
}

// a runner's next try or quarantine end is written rounded up to the minute
// (`blocker-sentences.ts:atUtcMinute`), so its milliseconds moving each heartbeat inside one minute
// while the hold stands never reach the words compared here
function comparable(text: string): string {
  return withoutReadingTimes(text);
}

/** Whether two holds say the same thing; `heldAt` is when it was written, never what it says. */
function sameReleaseHold(a: ReleaseHold | null, b: ReleaseHold): boolean {
  return (
    a !== null &&
    a.code === b.code &&
    comparable(a.reason) === comparable(b.reason) &&
    a.owes === b.owes &&
    a.waitingFor === b.waitingFor
  );
}

/**
 * The one reason every criteria-held row of a project with no runtime route shares (ISS-1346).
 * No run can clear it: nothing can read what the project serves, so no verdict a run writes can
 * be weighed. It is the project's to answer.
 */
export function runtimeUnroutedHold(missing: string, route: string): ReleaseHold {
  return {
    code: 'RELEASE_RUNTIME_UNROUTED',
    reason:
      `The automatic release carries only an issue whose every acceptance criterion is earned at ` +
      `what this project is serving, and nothing here can read what it is serving: ${missing}, ` +
      "and the production environment's runtime probes cannot say either. No verdict a run " +
      'records can be weighed until ' +
      `that changes, so this is the project's to answer and not this issue's: ${route}, and the ` +
      'next sweep weighs every waiting issue again.',
    owes: 'human',
    waitingFor: 'a way for this project to be read for what it is serving',
  };
}

export function targetUndeclaredHold(message: string): ReleaseHold {
  return {
    code: 'RELEASE_TARGET_UNDECLARED',
    reason: message,
    owes: 'human',
    waitingFor: 'a production environment with a deploy binding for the release to land on',
  };
}

export function gateUnreadableHold(message: string): ReleaseHold {
  return {
    code: 'RELEASE_GATE_UNREADABLE',
    reason:
      `The release gate for this project could not be read, so the automatic release did not ` +
      `decide anything about this issue: ${message}. Nothing was claimed or moved, and the next ` +
      'sweep reads the gate again.',
    owes: 'human',
    waitingFor: 'the release gate to be readable',
  };
}

export function criteriaUnreadableHold(message: string): ReleaseHold {
  return {
    code: 'RELEASE_CRITERIA_UNREADABLE',
    reason:
      `The verdicts on this issue could not be read, so the automatic release could not tell ` +
      `whether its criteria are earned: ${message}. Nothing was claimed or moved, and the next ` +
      'sweep reads them again.',
    owes: 'human',
    waitingFor: 'the verdicts to be readable',
  };
}

export function queuedBehindHold(carried: number): ReleaseHold {
  return {
    code: 'RELEASE_QUEUED_BEHIND',
    reason:
      `One release carries at most ${carried} issues, the oldest merges first, and this one is ` +
      'behind them. It was not sent this tick and goes in a later automatic release.',
    owes: 'agent',
    waitingFor: 'a later automatic release',
  };
}

/**
 * ISS-1126 (REQ-71 BC-13): the rows an automatic release would carry wait for the first of the
 * project's release triggers, none met yet. Names every trigger pending, and, as `waitingFor`, the
 * one whose wait ends first. Its words move only when what it names moves: an arrival, a trigger
 * met, or the policy changed.
 */
export function cutoffPendingHold(args: {
  projectId: string;
  pending: readonly { says: string }[];
  soonest: { kind: string; says: string } | null;
  from: 'project' | 'default';
}): ReleaseHold {
  const where =
    args.from === 'project'
      ? "this project's release triggers (`release.cutoff`)"
      : "Forge's default release triggers, since this project's document declares no `release.cutoff`";
  return {
    code: 'RELEASE_CUTOFF_PENDING',
    reason:
      `Eligible and waiting for the next batch: an automatic release is cut when the first of ` +
      `${where} is met, and none is yet. ${args.pending.map((p) => `${p.says}.`).join(' ')} A ` +
      `direct request cuts now (\`POST /api/projects/${args.projectId}/release-batches\`).`,
    owes: 'agent',
    waitingFor: args.soonest
      ? `the ${args.soonest.kind} trigger: ${args.soonest.says}`
      : 'an eligible outcome to meet a release trigger',
  };
}

/**
 * ISS-1126 (REQ-71 BC-14): the row is earned, but an outcome it delivers is not eligible: another
 * issue delivering it has not landed with its criteria earned, so no release carries part of it.
 */
export function outcomeIncompleteHold(
  outcomes: readonly { key: string; missing: readonly string[] }[],
): ReleaseHold {
  const said = outcomes.map((o) => `${o.key} waits on ${o.missing.join(', ')}`).join('; ');
  return {
    code: 'RELEASE_OUTCOME_INCOMPLETE',
    reason:
      `Earned, and held with the outcome it delivers: an outcome is released whole, once every ` +
      `issue delivering it has landed with its criteria earned, and ${said}. It goes in the first ` +
      'batch cut after they land.',
    owes: 'agent',
    waitingFor: `every issue delivering ${outcomes.map((o) => o.key).join(' and ')} to land earned`,
  };
}

/**
 * A project with no production environment: its landing is its delivery, recorded through the record
 * door, which the project's master holds outside strict and a project admin under it (REQ-79 r6 BC-17).
 */
export function noReleaseGateHold(owes: ReleaseHoldOwer): ReleaseHold {
  const who = owes === 'human' ? 'a person' : "the project's master";
  return {
    code: 'NO_RELEASE_GATE',
    reason:
      'This project declares no production environment, so no automatic release carries this issue: ' +
      `its landing on the working branch is its delivery, and it closes when ${who} records that ` +
      'landing (`POST /api/projects/:id/release-records`) at a commit holding its merge; the record ' +
      'reports each criterion by the pass it stands on.',
    owes,
    waitingFor: `${who} to record the landing`,
  };
}

/** The strict project's: a person records the landing. */
export const NO_RELEASE_GATE_HOLD: ReleaseHold = noReleaseGateHold('human');

export const NO_ACTOR_HOLD: ReleaseHold = {
  code: 'RELEASE_NO_ACTOR',
  reason:
    'This project has no owner for the automatic release to act as, so no release can be cut for ' +
    'this issue. Give the project an owner and the next sweep cuts it.',
  owes: 'human',
  waitingFor: 'an owner on the project',
};

// Owed by the release path that clears itself, or the agent owing an abort (ISS-961) or a shipped-in
// record; every other refusal names a declaration or a fleet a person has to change.
const AGENT_OWED: Readonly<Record<string, string>> = {
  BATCH_IN_FLIGHT: 'the release already in flight to finish',
  RELEASE_HELD_BY_ENDED_RUN: 'the abort of the ended release run named here',
  CLAIM_CONFLICT: 'the next sweep, after the claim another writer took is settled',
  RELEASE_GATE_CHECK_PENDING:
    "the project's declared gate check to finish; the next sweep reads it again",
  RELEASE_HEAD_ALREADY_TAGGED:
    'its agent to record the release already carrying its work, or to land the work it waits on',
  RELEASE_HEAD_ALREADY_SHIPPED:
    'its agent to record the release already carrying its work, or to land the work it waits on',
  RELEASE_DRAFT_HELD: "its master's hold on the next release cut to be lifted, or its date to pass",
};

/**
 * A refusal's words without the heartbeat ages `runnerHoldClause` puts in them. An age moves every
 * tick while the refusal stands still, so kept in, it would read as a new reason each sweep and
 * replace the hold every minute of an outage; stored, it would be false a minute later.
 */
function withoutAges(text: string): string {
  return text
    .replace(/ It is up and reporting, last seen \d+s ago\./g, ' It is up and reporting.')
    .replace(/ (?:It last reported|Last seen) \d+s ago\./g, '');
}

export function refusalHold(code: string, reasons: readonly string[]): ReleaseHold {
  const waitingFor = AGENT_OWED[code];
  return {
    code,
    reason: withoutAges(`The automatic release was refused: ${reasons.join(' ')}`),
    owes: waitingFor ? 'agent' : 'human',
    waitingFor: waitingFor ?? 'the refusal named here to be cleared',
  };
}

export function cutFailedHold(reasons: readonly string[]): ReleaseHold {
  return {
    code: 'RELEASE_CUT_FAILED',
    reason:
      `An automatic release attempt failed: ${withoutAges(reasons.join(' '))} This issue is unchanged: not ` +
      'claimed, not moved, no half-release. The next sweep tries again on its own.',
    owes: 'human',
    waitingFor: 'the failure named here to be fixed',
  };
}

/** The hold an aborted release leaves on its roster when the blocker it named is a person's. */
export const RELEASE_ABORT_BLOCKED = 'RELEASE_ABORT_BLOCKED';

/**
 * No unattended cut takes the row while this stands: the release that just tried it stopped on
 * something no run can change, and cutting it again would burn a run on the same refusal. A
 * person's act ends it — their own cut claims the row, or any move takes it off the gate.
 */
export function abortBlockedHold(args: {
  projectId: string;
  version: string | null;
  reason: string;
  waitingFor: string;
}): ReleaseHold {
  const release = args.version ? `Release ${args.version}` : 'The release';
  return {
    code: RELEASE_ABORT_BLOCKED,
    reason:
      `${release} was aborted by its release run, which named a blocker a person owns: ` +
      `${args.reason} No automatic release or schedule cuts this issue again while it stands. A ` +
      `person clears it: ${args.waitingFor}, then cut the release by hand (POST ` +
      `/api/projects/${args.projectId}/release-batches), which takes this hold off; or move the ` +
      'issue out of `awaiting_release` if it is not to ship.',
    owes: 'human',
    waitingFor: args.waitingFor,
  };
}

/**
 * The two holds a finish leaves on a roster issue it could not close (`unclosed-hold.ts`, ISS-811);
 * with `RELEASE_ABORT_BLOCKED` they hold an issue out of every unattended cut.
 */
export const RELEASE_UNCLOSED_QUESTION = 'RELEASE_UNCLOSED_QUESTION';
export const RELEASE_UNCLOSED_REFUSED = 'RELEASE_UNCLOSED_REFUSED';
export const RELEASE_SHIPPED_IN_OWED = 'RELEASE_SHIPPED_IN_OWED'; // its agent's record (`shipped-in.ts`)

/** What holds an issue out of every unattended cut: an aborted release's blocker, a finish's refusal, or an owed shipped-in record (ISS-888). */
const HELD_FROM_UNATTENDED_CUT: readonly string[] = [
  RELEASE_ABORT_BLOCKED,
  RELEASE_UNCLOSED_QUESTION,
  RELEASE_UNCLOSED_REFUSED,
  RELEASE_SHIPPED_IN_OWED,
];

/** The rows held out of every unattended cut: an aborted release left them for a person or their agent, or a finish could not close them. */
export async function heldFromUnattendedCut(issueIds: readonly string[]): Promise<Set<string>> {
  if (issueIds.length === 0) return new Set();
  const rows = await db
    .select({ issueId: releaseHolds.issueId })
    .from(releaseHolds)
    .where(
      and(
        inArray(releaseHolds.issueId, [...issueIds]),
        inArray(releaseHolds.code, [...HELD_FROM_UNATTENDED_CUT]),
        isNull(releaseHolds.clearedAt),
      ),
    );
  return new Set(rows.map((r) => r.issueId));
}

interface ReleaseHoldTally {
  /** Rows whose hold was written or replaced this call. */
  written: number;
  /** Rows already carrying this exact hold. */
  unchanged: number;
  /** Rows that had left the gate between the read and the write. */
  skipped: number;
}

/**
 * Write one hold onto each row. A row already held for the same words keeps its record, read again
 * under the row's lock so two writers racing to one reason leave one record; a changed reason
 * clears the standing record and adds the new one in one transaction, guarded on the row still
 * waiting unclaimed at the gate, so a row a release took in between is left as it is.
 */
export async function writeReleaseHolds(args: {
  projectId: string;
  issueIds: readonly string[];
  holdFor: (issueId: string) => ReleaseHold;
  now: Date;
}): Promise<ReleaseHoldTally> {
  const tally: ReleaseHoldTally = { written: 0, unchanged: 0, skipped: 0 };
  if (args.issueIds.length === 0) return tally;
  const standing = await standingHolds(args.issueIds);
  for (const issueId of args.issueIds) {
    const hold = args.holdFor(issueId);
    if (sameReleaseHold(standing.get(issueId) ?? null, hold)) {
      tally.unchanged += 1;
      continue;
    }
    const wrote = await db.transaction(async (tx) => {
      const waiting = (await tx.execute(sql`
        SELECT 1 FROM issues
         WHERE id = ${issueId}
           AND ${waitingForReleaseSql(sql`issues`)}
           AND release_batch_run_id IS NULL
         FOR UPDATE
      `)) as unknown as unknown[];
      if (waiting.length === 0) return 'skipped' as const;
      if (sameReleaseHold((await standingHolds([issueId], tx)).get(issueId) ?? null, hold)) {
        return 'unchanged' as const;
      }
      await tx
        .update(releaseHolds)
        .set({ clearedAt: args.now })
        .where(and(eq(releaseHolds.issueId, issueId), isNull(releaseHolds.clearedAt)));
      await tx.insert(releaseHolds).values({
        projectId: args.projectId,
        issueId,
        code: hold.code,
        reason: hold.reason,
        owes: hold.owes,
        waitingFor: hold.waitingFor,
        heldAt: args.now,
      });
      // a release holding work back for an unearned criterion is answered by the steward's output
      // check (REQ-48 BC-6, decision 1): a reaction to the hold, never a gate of its own
      if (hold.code === 'RELEASE_CRITERIA_UNEARNED') {
        await emitEvent(tx, 'release.held', {
          projectId: args.projectId,
          runId: null,
          held: [{ issueId, criteria: (hold.criteria ?? []).map(String) }],
        });
      }
      return 'written' as const;
    });
    tally[wrote] += 1;
  }
  return tally;
}

export async function standingHolds(
  issueIds: readonly string[],
  exec: Tx = db,
): Promise<Map<string, ReleaseHold>> {
  const rows = await exec
    .select({
      issueId: releaseHolds.issueId,
      code: releaseHolds.code,
      reason: releaseHolds.reason,
      owes: releaseHolds.owes,
      waitingFor: releaseHolds.waitingFor,
    })
    .from(releaseHolds)
    .where(and(inArray(releaseHolds.issueId, [...issueIds]), isNull(releaseHolds.clearedAt)));
  return new Map(rows.map(({ issueId, ...hold }) => [issueId, hold]));
}

/**
 * The hold each of these rows waits under, for a reader (the issue read, its standing): a row that
 * has left the gate or been claimed reads none even before `clearStaleReleaseHolds` clears its
 * record, since the wait it describes is over (`VISION: state-never-lies`). A row with none is absent.
 */
export function releaseHoldsOf(issueIds: readonly string[]): Promise<Map<string, ReleaseHoldView>> {
  // an issue's hold is its own: every project's asks are one read (ISS-1070 r6)
  return memoizedPerId('releaseHolds', issueIds, releaseHoldsRead);
}

async function releaseHoldsRead(
  issueIds: readonly string[],
): Promise<Map<string, ReleaseHoldView>> {
  if (issueIds.length === 0) return new Map();
  const rows = await db
    .select({
      issueId: releaseHolds.issueId,
      code: releaseHolds.code,
      reason: releaseHolds.reason,
      owes: releaseHolds.owes,
      waitingFor: releaseHolds.waitingFor,
      heldAt: releaseHolds.heldAt,
    })
    .from(releaseHolds)
    .innerJoin(issues, eq(issues.id, releaseHolds.issueId))
    .where(
      and(
        inArray(releaseHolds.issueId, [...issueIds]),
        isNull(releaseHolds.clearedAt),
        waitingForReleaseSql(sql`${issues}`),
        isNull(issues.releaseBatchRunId),
      ),
    );
  return new Map(
    rows.map(({ issueId, heldAt, ...hold }) => [
      issueId,
      { ...hold, heldAt: heldAt.toISOString() },
    ]),
  );
}

/** Take the hold off these rows: a release claimed them, or nothing holds them any more. */
export async function clearReleaseHolds(
  issueIds: readonly string[],
  now: Date = new Date(),
): Promise<number> {
  if (issueIds.length === 0) return 0;
  const cleared = await db
    .update(releaseHolds)
    .set({ clearedAt: now })
    .where(and(inArray(releaseHolds.issueId, [...issueIds]), isNull(releaseHolds.clearedAt)))
    .returning({ id: releaseHolds.id });
  return cleared.length;
}

/** Take the hold off every row of a project the automatic release no longer covers. */
export async function clearProjectReleaseHolds(
  projectId: string,
  now: Date = new Date(),
): Promise<number> {
  const cleared = await db
    .update(releaseHolds)
    .set({ clearedAt: now })
    .where(and(eq(releaseHolds.projectId, projectId), isNull(releaseHolds.clearedAt)))
    .returning({ id: releaseHolds.id });
  return cleared.length;
}

/**
 * Take the hold off every row that is no longer waiting unclaimed for a release
 * (`waitingForReleaseSql`), whichever route took it there — a release claim or record, a reopen. Without it the first hold a row is
 * given outlives the wait it describes.
 */
export async function clearStaleReleaseHolds(now: Date = new Date()): Promise<number> {
  const cleared = (await db.execute(sql`
    UPDATE release_holds h
       SET cleared_at = ${sqlTimestamp(now)}
      FROM issues i
     WHERE h.issue_id = i.id
       AND h.cleared_at IS NULL
       AND (NOT ${waitingForReleaseSql(sql`i`)} OR i.release_batch_run_id IS NOT NULL)
    RETURNING h.id
  `)) as unknown as Array<{ id: string }>;
  if (cleared.length > 0) {
    logger.info({ cleared: cleared.length }, 'release-hold: holds cleared on rows that moved on');
  }
  return cleared.length;
}
