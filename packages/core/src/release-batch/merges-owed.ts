// What a project's master owes its running releases, read on every sweep (`masters/owed.ts`): the
// merges of an accepted change-request release, which runs no job and holds no session, so nothing
// but the master makes them (REQ-71 BC-4); and the approval request a release the project requires
// approval for has not asked yet, whose route the master is told by name (ISS-591).

import { whoOwes } from '@forge/contracts/who-owes';
import { desc, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { releaseApprovals } from '../db/schema-release-ledger.js';
import { issueDisplayIds } from '../issues/index.js';
import { approvalRequired, readOwedPolicy, readReleasePath } from '../project-config/index.js';
import { namesNoEnvironment } from './approval-evidence.js';
import { changeRequestStates, label, mergeStepsOf } from './change-request-roster.js';
import { holdingAt, readReleaseStanding } from './release-standing.js';
import { tagOwedOf } from './release-tag-record.js';

/** The next merge an accepted change-request release waits on. */
export interface ReleaseMergeOwed {
  runId: string;
  version: string | null;
  /** The first request in the declared order the host has not merged, and an issue it delivers. */
  next: { label: string; number: number; issueId: string; issueKey: string };
  merged: number;
  total: number;
}

/** A running release whose project requires approval, with no request asked. */
export interface ReleaseApprovalOwed {
  runId: string;
  version: string | null;
  namesNoEnvironment?: boolean;
}

interface RunRow {
  id: string;
  metadata: unknown;
  release_version: string | null;
}

async function runningReleases(projectId: string): Promise<RunRow[]> {
  return [
    ...(await db.execute<RunRow & Record<string, unknown>>(sql`
      SELECT r.id, r.metadata, r.release_version
        FROM pipeline_runs r
       WHERE r.project_id = ${projectId}
         AND r.kind = 'system'
         AND r.status = 'running'
         AND (r.metadata->>'source') = 'release-batch'
       ORDER BY r.started_at`)),
  ];
}

/** Each run's latest approval decision: `approved`, `returned`, `pending`, or absent where none was asked. */
async function latestDecisions(runIds: readonly string[]) {
  const out = new Map<string, 'approved' | 'returned' | 'pending'>();
  if (runIds.length === 0) return out;
  const rows = await db
    .select({ runId: releaseApprovals.runId, decision: releaseApprovals.decision })
    .from(releaseApprovals)
    .where(inArray(releaseApprovals.runId, [...runIds]))
    .orderBy(desc(releaseApprovals.requestedAt), desc(releaseApprovals.id));
  for (const r of rows) if (!out.has(r.runId)) out.set(r.runId, r.decision ?? 'pending');
  return out;
}

export async function mergerOf(projectId: string): Promise<string> {
  return whoOwes('release.merge', await readOwedPolicy(projectId)).by === 'person'
    ? 'a person merges them on the host (release.mergedBy)'
    : 'the project’s master merges them';
}

function mergeHeld(metadata: unknown, now: Date): boolean {
  const { hold } = readReleaseStanding(metadata);
  return hold?.act === 'standing.act.mergeInOrder' && holdingAt(hold, now) !== null;
}

/**
 * The accepted change-request releases of a project with a merge still to make, each naming the next
 * request in its declared order. A release is accepted when its latest approval is approved, or where
 * the project requires none and none was asked: the same rule the merge door admits by
 * (`approvals.ts:assertApprovalAllowsAttempt`). One whose every request merged is its settle's, not
 * the master's, and is not owed, except a promotion merged on the host that Forge has not recorded:
 * the host's report writes nothing (ISS-774), so its last step stays owed until the master records
 * it through the same merge route, whose settle owes the release's tag on that merge (REQ-63 BC-13).
 */
export async function releaseMergesOwed(projectId: string): Promise<ReleaseMergeOwed[]> {
  // a person merges this project's requests on the host (`release.mergedBy`, ISS-1090): none is the master's
  if (whoOwes('release.merge', await readOwedPolicy(projectId)).by === 'person') return [];
  const now = new Date();
  const runs = (await runningReleases(projectId)).filter(
    (r) => mergeStepsOf(r.metadata) && !mergeHeld(r.metadata, now),
  );
  if (runs.length === 0) return [];
  const [decisions, required] = await Promise.all([
    latestDecisions(runs.map((r) => r.id)),
    approvalRequired(projectId),
  ]);
  const accepted = runs.filter((r) => {
    const d = decisions.get(r.id);
    return d === 'approved' || (d === undefined && !required);
  });
  const steps = accepted.flatMap((r) => mergeStepsOf(r.metadata) ?? []);
  if (steps.length === 0) return [];
  const [stateOf, keys] = await Promise.all([
    changeRequestStates(steps.map((s) => s.pullRequestId)),
    issueDisplayIds(steps.flatMap((s) => s.issueIds.slice(0, 1))),
  ]);
  return accepted.flatMap((r) => {
    const order = mergeStepsOf(r.metadata) ?? [];
    const unrecorded =
      (r.metadata as { promotion?: unknown } | null)?.promotion && !tagOwedOf(r.metadata)
        ? order.at(-1)
        : undefined;
    const next = order.find((s) => stateOf.get(s.pullRequestId) !== 'merged') ?? unrecorded;
    const issueId = next?.issueIds[0];
    if (!next || !issueId) return [];
    return [
      {
        runId: r.id,
        version: r.release_version,
        next: {
          label: label(next),
          number: next.number,
          issueId,
          issueKey: keys.get(issueId) ?? issueId,
        },
        merged: order.filter((s) => stateOf.get(s.pullRequestId) === 'merged').length,
        total: order.length,
      },
    ];
  });
}

/** The running releases of a project that requires approval and has none asked (ISS-591). */
export async function releaseApprovalsOwed(projectId: string): Promise<ReleaseApprovalOwed[]> {
  const runs = await runningReleases(projectId);
  if (runs.length === 0 || !(await approvalRequired(projectId))) return [];
  const [decisions, read] = await Promise.all([
    latestDecisions(runs.map((r) => r.id)),
    readReleasePath(projectId),
  ]);
  const environment = read.ok ? { namesNoEnvironment: namesNoEnvironment(read.path) } : {};
  return runs
    .filter((r) => !decisions.has(r.id))
    .map((r) => ({ runId: r.id, version: r.release_version, ...environment }));
}
