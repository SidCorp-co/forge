/**
 * The trail a mark or an unmark leaves, and its one reader.
 *
 * The tracker keeps no column for the commit an `asserted` mark claims. The marker
 * (`merge-marker.ts` `writeMarkTrail`) keeps it two ways in its own transaction: as the first line
 * of the audit comment people read (`markTrailLabel`), and as the record this module reads, one
 * `activity_log` row per mark or unmark (`recordMarkTrail`). Only the record is read. A comment is
 * text anybody with a comment door can type, and its author is the caller either way, so a comment
 * shaped like a trail line is never a claim and never an unmark (ISS-489 r5; kernel input,
 * `VISION: kernel-hard-policy-soft`).
 *
 * The claim that stands is the CURRENT mark's own: the newest stamped mark or unmark, read only where
 * it is a mark naming a commit. A later unmark withdrew every earlier claim, and a later mark naming
 * no commit is the current mark and claims none (ISS-489 r4: round 1's withdrawn claim closed the
 * issue into the release that shipped round 1). A mark the first stamp outranked records
 * `stamped: false` and claims nothing.
 *
 * An unmark made before the record existed is read from the activity feed's own row for it: the
 * `issue.updated` row the unmark's event wrote, setting `mergedAt` to null, which only an unmark does
 * (`merge-record.ts` `clearIssueMerge`). A claim from then has no record and counts as none: the
 * issue reads as marked with no claim until it is marked again.
 */

import { type SQL, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { uuidArray } from '../db/raw-sql.js';
import { memoizedPerId } from '../db/read-memo.js';
import { type Actor, recordActivityTx } from './activity.js';
import type { CommitReading } from './commit-landing.js';
import type { LandingEvidence } from './gate-log.js';
import { unmarkReasonOf } from './landed-at.js';
import type { MarkSaid } from './mark-said.js';

/** The first line of the audit comment a mark (`commit` claimed or observed) or an unmark leaves. */
export function markTrailLabel(
  op: 'mark' | 'unmark',
  target: string | undefined,
  commit: string | null,
): string {
  if (op === 'unmark') return 'unmark';
  return `mark_merged${target ? ` target=${target}` : ''}${commit ? ` commit=${commit}` : ''}`;
}

/** The only commit a mark's claim is read as: the whole sha, never an abbreviation of one. */
export const CLAIMABLE_COMMIT = /^[0-9a-f]{40}$/i;

/** Written into a mark's comment when the first stamp outranked it, so it claims nothing. */
export const NOT_STAMPED = 'NOT stamped by this call';

/** The `activity_log` actions the marker writes, and the only trail this module reads. */
export const MARK_RECORD = 'issue.mergeMarked';
export const UNMARK_RECORD = 'issue.mergeUnmarked';

/** One trail record, in the marker's transaction, beside the audit comment it stands for. */
export async function recordMarkTrail(
  tx: Tx,
  trail: {
    issueId: string;
    actor: Actor;
    commentId: string;
  } & (
    | {
        op: 'mark';
        target: string | null;
        commit: string | null;
        stamped: boolean;
        criteria?: number[];
        /** What the call named, as named, the run holding the issue, and the repository's reading
         *  of a named commit (`mark-said.ts`, ISS-1017). */
        said: MarkSaid;
        run: string | null;
        commitReading: CommitReading | null;
        /** The gate log's exit and the unjudged claims the landing held (`gate-log.ts`, ISS-2415). */
        evidence?: LandingEvidence;
      }
    | {
        op: 'unmark';
        reason: string | null;
        priorCommit: string | null;
        priorMergedAt: Date | null;
      }
  ),
): Promise<void> {
  const { issueId, actor, commentId } = trail;
  await recordActivityTx(tx, {
    issueId,
    actor,
    action: trail.op === 'mark' ? MARK_RECORD : UNMARK_RECORD,
    payload:
      trail.op === 'mark'
        ? {
            commentId,
            target: trail.target,
            commit: trail.commit,
            stamped: trail.stamped,
            ...(trail.criteria ? { criteria: trail.criteria } : {}),
            said: trail.said,
            run: trail.run,
            commitReading: trail.commitReading,
            ...(trail.evidence ? { evidence: trail.evidence } : {}),
          }
        : {
            commentId,
            reason: trail.reason,
            priorCommit: trail.priorCommit,
            priorMergedAt: trail.priorMergedAt,
          },
  });
}

export async function unmarkTrailOf(
  tx: Tx,
  prior: { id: string; status: string; mergedCommitSha: string | null; mergedAt: Date | null },
  unmark: { reason: string | undefined } | null,
): Promise<{ reason: string | null; priorCommit: string | null; priorMergedAt: Date | null }> {
  if (!unmark) return { reason: null, priorCommit: null, priorMergedAt: null };
  const claimed = (await currentMarkClaims([prior.id], tx)).get(prior.id);
  return {
    reason: prior.status === 'closed' ? null : unmarkReasonOf(unmark.reason),
    priorCommit: prior.mergedCommitSha ?? claimed ?? null,
    priorMergedAt: prior.mergedAt,
  };
}

/** An unmark: its record, or the feed's row for an unmark made before records existed. */
const IS_UNMARK = sql`(a.action = ${UNMARK_RECORD}
  OR (a.action = 'issue.updated'
      AND a.payload -> 'changes' @> '[{"path":["mergedAt"],"after":null}]'::jsonb))`;

/** A mark the stamp took. A mark it outranked changed nothing and is not the current mark. */
const IS_STAMPED_MARK = sql`(a.action = ${MARK_RECORD} AND (a.payload ->> 'stamped')::boolean)`;

/**
 * The issue row aliased `i` has a current mark claiming a whole commit, as `currentMarkClaims` reads
 * it: the newest stamped mark or unmark is a mark naming one. Never NULL.
 */
export function markClaimsCommitSql(i: SQL): SQL {
  return sql`coalesce((
    SELECT CASE WHEN a.action = ${MARK_RECORD} THEN a.payload ->> 'commit' END ~* '^[0-9a-f]{40}$'
      FROM activity_log a
     WHERE a.issue_id = ${i}.id AND (${IS_STAMPED_MARK} OR ${IS_UNMARK})
     ORDER BY a.created_at DESC, (a.action = ${MARK_RECORD}) ASC
     LIMIT 1), false)`;
}

/**
 * The issue row aliased `i` carries a mark naming no evidence (ISS-1345): stamped, with no observed
 * commit, no landing, no artifact and no paths a box read, and its current trail record claims no
 * whole commit. The tracker keeps no column for the commit an `asserted` mark claims, so the columns
 * alone cannot tell `{}` from a mark at an unvouched commit: the claim is read off the trail, by the
 * reader every claim is read by (`markClaimsCommitSql`). A row with no trail record claims nothing.
 */
export function evidenceFreeMarkSql(i: SQL): SQL {
  return sql`(${i}.merged_at IS NOT NULL
    AND coalesce(trim(${i}.merged_commit_sha), '') = ''
    AND ${i}.merged_landing IS NULL
    AND ${i}.merged_artifacts IS NULL
    AND ${i}.merged_paths IS NULL
    AND NOT ${markClaimsCommitSql(i)})`;
}

/**
 * The commit the issue row aliased `i` is marked at, lower-cased, as `markedCommitsOf` reads it: the
 * observed merge's `merged_commit_sha`, else the whole commit its current mark claims. NULL where
 * neither: a mark naming no whole commit, an unmark, or no mark at all.
 */
export function markedCommitSql(i: SQL): SQL {
  return sql`coalesce(nullif(lower(${i}.merged_commit_sha), ''), (
    SELECT CASE WHEN a.action = ${MARK_RECORD}
                 AND a.payload ->> 'commit' ~* '^[0-9a-f]{40}$'
                THEN lower(a.payload ->> 'commit') END
      FROM activity_log a
     WHERE a.issue_id = ${i}.id AND (${IS_STAMPED_MARK} OR ${IS_UNMARK})
     ORDER BY a.created_at DESC, (a.action = ${MARK_RECORD}) ASC
     LIMIT 1))`;
}

/**
 * When the issue row aliased `i` last landed: its newest stamped mark, else the observed merge's
 * `merged_at`. NULL where neither. A verdict written after it judged this landing, so a close's
 * verdict never displaces it (`criteria/close-verdicts.ts`).
 */
export function markedAtSql(i: SQL): SQL {
  return sql`coalesce((
    SELECT max(a.created_at) FROM activity_log a
     WHERE a.issue_id = ${i}.id AND ${IS_STAMPED_MARK}), ${i}.merged_at)`;
}

/**
 * The commit each issue's current mark claims, by issue id; an issue whose newest trail record is an
 * unmark, or a mark naming no whole commit, is absent. On an exact tie the unmark is read as newer,
 * so a withdrawn claim is never the one that stands.
 */
export function currentMarkClaims(
  issueIds: readonly string[],
  executor: Pick<Tx, 'execute'> = db,
): Promise<Map<string, string>> {
  if (executor !== db) return markClaimsRead(issueIds, executor);
  // an issue's mark is its own: every project's asks are one read (ISS-1070 r6)
  return memoizedPerId('currentMarkClaims', issueIds, (some) => markClaimsRead(some, db));
}

async function markClaimsRead(
  issueIds: readonly string[],
  executor: Pick<Tx, 'execute'>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (issueIds.length === 0) return out;
  const found = (await executor.execute(sql`
    SELECT DISTINCT ON (a.issue_id) a.issue_id,
           CASE WHEN a.action = ${MARK_RECORD} THEN a.payload ->> 'commit' END AS sha
      FROM activity_log a
     WHERE a.issue_id = ANY(${uuidArray(issueIds)})
       AND (${IS_STAMPED_MARK} OR ${IS_UNMARK})
     ORDER BY a.issue_id, a.created_at DESC, (a.action = ${MARK_RECORD}) ASC
  `)) as unknown as Array<{ issue_id: string; sha: string | null }>;
  for (const r of found) {
    const sha = r.sha?.toLowerCase() ?? null;
    if (sha && CLAIMABLE_COMMIT.test(sha)) out.set(r.issue_id, sha);
  }
  return out;
}

/**
 * When each issue's current mark was recorded, by issue id: the newest stamped mark, where no unmark
 * came after it. An issue whose newest trail record is an unmark, or that has none, is absent.
 */
export async function currentMarkTimes(
  issueIds: readonly string[],
  executor: Pick<Tx, 'execute'> = db,
): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (issueIds.length === 0) return out;
  const found = (await executor.execute(sql`
    SELECT DISTINCT ON (a.issue_id) a.issue_id, a.created_at AS at,
           (a.action = ${MARK_RECORD}) AS marked
      FROM activity_log a
     WHERE a.issue_id = ANY(${uuidArray(issueIds)})
       AND (${IS_STAMPED_MARK} OR ${IS_UNMARK})
     ORDER BY a.issue_id, a.created_at DESC, (a.action = ${MARK_RECORD}) ASC
  `)) as unknown as Array<{ issue_id: string; at: Date | string; marked: boolean }>;
  for (const r of found) if (r.marked) out.set(r.issue_id, new Date(r.at));
  return out;
}

/** The commit an issue's mark names, and how Forge holds it: watched land, or the marker's own word. */
export interface MarkedCommit {
  sha: string;
  provenance: 'observed' | 'asserted';
}

/**
 * The commit each issue's mark names, by issue id (ISS-774: the agent's mark is the record, so the
 * commit it states is read back as stated, never only from the audit comment's prose): an observed
 * merge's `merged_commit_sha`, else the current asserted mark's recorded claim. Absent where neither.
 */
export async function markedCommitsOf(
  issueIds: readonly string[],
  executor: Pick<Tx, 'execute'> = db,
): Promise<Map<string, MarkedCommit>> {
  const out = new Map<string, MarkedCommit>();
  if (issueIds.length === 0) return out;
  const rows = (await executor.execute(sql`
    SELECT id, merged_commit_sha AS sha FROM issues
     WHERE id = ANY(${uuidArray(issueIds)})
  `)) as unknown as Array<{ id: string; sha: string | null }>;
  for (const r of rows)
    if (r.sha) out.set(r.id, { sha: r.sha.toLowerCase(), provenance: 'observed' });
  const claims = await currentMarkClaims(
    rows.filter((r) => !r.sha).map((r) => r.id),
    executor,
  );
  for (const [id, sha] of claims) out.set(id, { sha, provenance: 'asserted' });
  return out;
}

export function currentTrailRecordSql(i: SQL): SQL {
  return sql`LATERAL (
    SELECT a.created_at AS at, (a.action = ${MARK_RECORD}) AS marked,
           CASE WHEN a.action = ${MARK_RECORD} THEN a.payload ->> 'commit' END AS claim
      FROM activity_log a
     WHERE a.issue_id = ${i}.id AND (${IS_STAMPED_MARK} OR ${IS_UNMARK})
     ORDER BY a.created_at DESC, (a.action = ${MARK_RECORD}) ASC
     LIMIT 1)`;
}

/** When `issueId` was last unmarked, from its trail records; null where it never was. */
export async function lastUnmarkedAt(
  issueId: string,
  executor: Pick<Tx, 'execute'> = db,
): Promise<Date | null> {
  const [row] = (await executor.execute(sql`
    SELECT max(a.created_at) AS at FROM activity_log a
     WHERE a.issue_id = ${issueId}::uuid AND ${IS_UNMARK}
  `)) as unknown as Array<{ at: Date | string | null }>;
  return row?.at ? new Date(row.at) : null;
}
