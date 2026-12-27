// A cut's roster is taken at the head it builds (ISS-1649, orchestrator 2026-12-07).
//
// A release run claims its roster when it is cut, and its range report names the head it builds
// later. Where work lands on the branch production deploys from in between, as dev does while builders
// keep landing, the head carries landings the roster never saw, and dev is never rewritten, so no head
// holding only the roster's landings exists: cut 4 of 0.4.0-dev.959 was refused
// RELEASE_RANGE_OUTSIDE_ROSTER for ISS-1639, marked merged after the roster froze.
//
// So the head decides. Of the gate issues outside the roster the reported head carries
// (`range-outside.ts:readOutsideLandings`), each marked merged after the roster was taken and claimed
// by no run joins it here, at its release step, and the run names it (`metadata.rosterJoined`). One
// that was already waiting when the roster was taken, and was left out of it, was held out (ISS-962:
// agenfold's ISS-144, held for the next draft) and still refuses the report by name, as does one
// another run claimed. A landing the head does not carry is never read here: it waits for the next cut.

import { inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { issues, pipelineRuns } from '../db/schema.js';
import { claimIssuesForRelease, setWorkStep } from '../issues/index.js';
import { writeRunMetadata } from '../pipeline/index.js';
import { projectCreatorOf } from '../projects/index.js';
import { RELEASE_GATE_STATUS } from './gate.js';
import { moveClaimedToGate } from './gate-move.js';
import type { OutsideIssue } from './range-outside.js';

/** One issue a cut took in at the head it reported. */
export interface RosterJoined {
  issueKey: string;
  commit: string | null;
  head: string;
  at: string;
}

/** The carried issues split: those landed during the cut, and those held out of it. */
export interface CarriedSplit {
  joining: OutsideIssue[];
  heldOut: OutsideIssue[];
}

/**
 * Of `carried`, those marked merged after `runId` took its roster and claimed by no run (`joining`),
 * and the rest (`heldOut`): waiting when the roster was taken and left out of it, or another run's.
 */
export async function splitCarried(
  runId: string,
  carried: readonly OutsideIssue[],
): Promise<CarriedSplit> {
  if (carried.length === 0) return { joining: [], heldOut: [] };
  const rows = await db
    .select({ id: issues.id })
    .from(issues)
    .where(
      sql`${inArray(
        issues.id,
        carried.map((i) => i.id),
      )} AND ${issues.releaseBatchRunId} IS NULL AND ${issues.mergedAt} > (
        SELECT ${pipelineRuns.createdAt} FROM ${pipelineRuns} WHERE ${pipelineRuns.id} = ${runId}
      )`,
    );
  const landedDuring = new Set(rows.map((r) => r.id));
  return {
    joining: carried.filter((i) => landedDuring.has(i.id)),
    heldOut: carried.filter((i) => !landedDuring.has(i.id)),
  };
}

/**
 * Claim `joining` onto `runId` at its release step and name each on the run with the head that
 * carried it. Answers the issues it could not claim: another run took them between the read and here.
 */
export async function joinAtHead(args: {
  projectId: string;
  runId: string;
  head: string;
  joining: readonly OutsideIssue[];
}): Promise<OutsideIssue[]> {
  const { joining } = args;
  if (joining.length === 0) return [];
  const claimed = await claimIssuesForRelease({
    projectId: args.projectId,
    issueIds: joining.map((i) => i.id),
    gateStatus: RELEASE_GATE_STATUS,
    runId: args.runId,
  });
  const creator = await projectCreatorOf(args.projectId);
  if (!creator) throw new Error(`project ${args.projectId} has no creator to move its landing`);
  const moved = await moveClaimedToGate(claimed, args.runId, creator);
  for (const row of moved) if (row.status !== 'closed') await setWorkStep(db, row.id, 'release');
  const took = new Set(moved.map((r) => r.id));
  const at = new Date().toISOString();
  const named: RosterJoined[] = joining
    .filter((i) => took.has(i.id))
    .map((i) => ({ issueKey: i.key, commit: i.commit, head: args.head, at }));
  if (named.length > 0) {
    const [run] = await db
      .select({ joined: sql<unknown>`${pipelineRuns.metadata} -> 'rosterJoined'` })
      .from(pipelineRuns)
      .where(sql`${pipelineRuns.id} = ${args.runId}`);
    const before = Array.isArray(run?.joined) ? (run.joined as RosterJoined[]) : [];
    await writeRunMetadata(args.runId, {
      merge: { rosterJoined: [...before, ...named] },
      touch: true,
    });
  }
  return joining.filter((i) => !took.has(i.id));
}
