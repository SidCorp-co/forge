// What waits for a release (ISS-1062): landed work, `awaiting_release`, and an issue closed met in
// scope from there, merge recorded, that no shipped release holds yet. `closed` says the criteria
// were met, never that the work is live, so a release carries such an issue as one at the gate: the
// claim, draft, sweep and record door read this one predicate, and over a closed issue a release
// moves no status; `releasedSql` then reads it released.
//
// Only a close on the machine that has the holder's close counts (`IN_SCOPE_CLOSE_SINCE`): a row
// closed under the release-only rule keeps what it holds and joins no roster. A design-only or
// adoption-only close ships nothing a release carries, so it waits for none; nor a close outside git
// (ISS-1129) or on a bare mark that says it changed no code (FB-1673): no build holds either.

import { ISSUE_MACHINE } from '@forge/contracts/issue-machine';
import { type SQL, sql } from 'drizzle-orm';
import { designOnlyMarkSql } from './design-delivery.js';
import {
  landedSql,
  mergeSinceLastReopenSql,
  releasesThroughChangeRequestsSql,
} from './host-landing.js';
import { markClaimsCommitSql } from './mark-trail.js';
import { releasedSql } from './release-evidence.js';

export const SHIPPED_IN_NONE = 'issue.shippedInNone';

/** A draft roster member taken off the draft at the standing door, with its reason (ISS-2276 c8). */
export const DRAFT_DROPPED = 'release.draftDropped';

/** The issue row aliased `i` was dropped from a draft since it last landed: no draft or cut takes it until it lands again. Never NULL. */
export function droppedFromDraftSql(i: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM activity_log d
     WHERE d.issue_id = ${i}.id AND d.action = ${DRAFT_DROPPED}
       AND d.created_at >= coalesce(${i}.merged_at, '-infinity'::timestamptz))`;
}

/** The shape of the issue machine on which the holder's close (`met.in.scope`) was first declared. */
const IN_SCOPE_SHAPE = 'a7a32987';

/** The first machine version whose close from `awaiting_release` may be the holder's, not a release's. */
export const IN_SCOPE_CLOSE_SINCE = (() => {
  const at = ISSUE_MACHINE.shapes.indexOf(IN_SCOPE_SHAPE);
  if (at < 0) {
    throw new Error(
      `the issue machine records no shape ${IN_SCOPE_SHAPE}, the one that declared the holder's close: whatever replaced it says from which version a closed issue may still wait for a release`,
    );
  }
  return at + 1;
})();

/**
 * The issue row aliased `i` carries an adoption record alone (REQ-5 BC-17), as
 * `merge-mark-kind.ts:adoptionOnlyStamp` reads it: no commit, no read paths, and every artifact an
 * `adoption` one. Never NULL.
 */
export function adoptionOnlyMarkSql(i: SQL): SQL {
  return sql`coalesce((${i}.merged_at IS NOT NULL
    AND coalesce(trim(${i}.merged_commit_sha), '') = ''
    AND ${i}.merged_paths IS NULL
    AND jsonb_typeof(${i}.merged_artifacts) = 'array'
    AND jsonb_array_length(${i}.merged_artifacts) > 0
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(${i}.merged_artifacts) aa
                     WHERE aa->>'surface' IS DISTINCT FROM 'adoption')), false)`;
}

/**
 * The issue row aliased `i` carries a mark that names its landing outside git (ISS-1129, agenfold
 * ISS-272): artifacts or a landing text (FB-1424), no commit in `merged_commit_sha` or claimed by its
 * current mark, no read paths. No build a release deploys holds it, and once closed met in scope it
 * shipped on its own record. Design-only and adoption-only marks are this shape too. Never NULL.
 */
export function outsideGitMarkSql(i: SQL): SQL {
  // CASE, not AND: Postgres may evaluate an AND's operands in any order, and the trail read is the
  // only costly one, so it runs only for a row whose own columns already read artifacts-only
  return sql`(CASE WHEN ${i}.merged_at IS NOT NULL
      AND coalesce(trim(${i}.merged_commit_sha), '') = ''
      AND ${i}.merged_paths IS NULL
      AND ((jsonb_typeof(${i}.merged_artifacts) = 'array'
            AND jsonb_array_length(${i}.merged_artifacts) > 0)
           OR coalesce(trim(${i}.merged_landing), '') <> '')
    THEN NOT ${markClaimsCommitSql(i)}
    ELSE false END)`;
}

/** Closed on a bare mark, saying it changed no code: a Skip note, or no release recorded since. */
export function noCodeClosedSql(i: SQL): SQL {
  return sql`(CASE WHEN ${i}.status <> 'closed' OR ${i}.merged_at IS NULL
        OR coalesce(trim(${i}.merged_commit_sha), '') <> '' OR ${i}.merged_landing IS NOT NULL
        OR ${i}.merged_artifacts IS NOT NULL OR ${i}.merged_paths IS NOT NULL THEN false
      WHEN coalesce(${i}.release_notes ->> 'section' = 'Skip', false) THEN NOT ${markClaimsCommitSql(i)}
      WHEN NOT EXISTS (SELECT 1 FROM activity_log a
                        WHERE a.issue_id = ${i}.id AND a.action = ${SHIPPED_IN_NONE}) THEN false
      ELSE NOT ${markClaimsCommitSql(i)} AND EXISTS (
        SELECT 1 FROM activity_log a
         WHERE a.issue_id = ${i}.id AND a.action = ${SHIPPED_IN_NONE}
           AND a.created_at > coalesce((
             SELECT max(c.created_at) FROM kernel_transitions c
              WHERE c.entity = 'issue' AND c.entity_id = ${i}.id AND c.to_status = 'closed'),
             '-infinity'::timestamptz))
    END)`;
}

/**
 * The issue row aliased `i` is `closed` met in scope by its holder and no shipped release holds its
 * work yet: its merge recorded, its newest close the `awaiting_release` edge on a machine that has
 * the holder's close, holding code a build carries, and not `releasedSql`. Never NULL.
 */
export function closedUnreleasedSql(i: SQL): SQL {
  return sql`(${closedMetInScopeSql(i)} AND NOT ${releasedSql(sql`${i}.id`, sql`${i}.project_id`)})`;
}

export function closedMetInScopeSql(i: SQL): SQL {
  return sql`(${i}.status = 'closed'
    AND ${i}.merged_at IS NOT NULL
    AND NOT ${designOnlyMarkSql(i)}
    AND NOT ${adoptionOnlyMarkSql(i)}
    AND NOT ${outsideGitMarkSql(i)}
    AND NOT ${noCodeClosedSql(i)}
    AND coalesce((
      SELECT c.from_status = 'awaiting_release' AND coalesce(c.machine_version, 0) >= ${IN_SCOPE_CLOSE_SINCE}
        FROM kernel_transitions c
       WHERE c.entity = 'issue' AND c.entity_id = ${i}.id AND c.to_status = 'closed'
       ORDER BY c.created_at DESC, c.id DESC LIMIT 1), false))`;
}

/** Landed, and no release has moved it to `awaiting_release` yet (REQ-137 BC-2). Never NULL. */
export function landedUnclaimedSql(i: SQL): SQL {
  return sql`coalesce((
    (${i}.status = 'in_progress' AND NOT ${designOnlyMarkSql(i)}
      AND ((${landedSql(i)} AND ${mergeSinceLastReopenSql(i)})
        OR (${releasesThroughChangeRequestsSql(i)} AND EXISTS (
              SELECT 1 FROM repo_pull_request_issues l
                JOIN repo_pull_requests pr ON pr.id = l.pull_request_id
               WHERE l.issue_id = ${i}.id AND pr.state = 'open' AND NOT pr.draft))))
    OR (${i}.status = 'open' AND ${i}.merged_at IS NOT NULL
      AND coalesce(trim(${i}.merged_commit_sha), '') = '' AND ${i}.merged_paths IS NULL
      AND NOT EXISTS (SELECT 1 FROM project_config_documents d
                       WHERE d.project_id = ${i}.project_id
                         AND coalesce(d.document -> 'source' ->> 'type', 'none') <> 'none'))
  ), false)`;
}

/**
 * The issue row aliased `i` waits for a release: landed and unclaimed (`landedUnclaimedSql`), at `awaiting_release`, or `closedUnreleasedSql`.
 * Claimed or not: a reader asking for the unclaimed roster adds `release_batch_run_id IS NULL`.
 */
export function waitingForReleaseSql(i: SQL): SQL {
  return sql`((${i}.status = 'awaiting_release' OR ${landedUnclaimedSql(i)} OR ${closedUnreleasedSql(i)})
    AND NOT ${droppedFromDraftSql(i)})`;
}

/**
 * Where a claim at `gateStatus` reads its rows: the release gate and `closed` are both the roster
 * (`waitingForReleaseSql`); any other status (a draft filed for an owed merge) is that status alone.
 */
export function waitingAtSql(i: SQL, gateStatus: string): SQL {
  return gateStatus === 'awaiting_release' || gateStatus === 'closed'
    ? waitingForReleaseSql(i)
    : sql`${i}.status = ${gateStatus}`;
}
