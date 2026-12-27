/**
 * An issue route's carriers as the feedback list reads them: each carrier's row, and which of them a
 * planned item still waits on. A carrier its holder closed met in scope waits for the release that
 * carries it (`issues/waiting-for-release.ts:closedUnreleasedSql`): `closed` says its criteria were
 * met in scope, never that its work is live (ISS-1062).
 */

import type { FeedbackCarrierView, FeedbackRouteView } from '@forge/contracts/feedback';
import { ISSUE_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { inIds } from '../db/raw-sql.js';
import { memoizedPerId, rowsPerId } from '../db/read-memo.js';
import { issues, pipelineRuns } from '../db/schema.js';
import { issueCriteria } from '../db/schema-issue-criteria.js';
import { closedUnreleasedSql, waitingRows } from '../issues/index.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { isSpecCategory } from '../lib/spec-issue.js';
import type { CarryingRelease } from './dependents.js';
import type { Row } from './read.js';

/** One carrier as the list's `Linked.issues` holds it: its key, standing at the gate and held criteria. */
export function carrierEntryOf(
  i: Awaited<ReturnType<typeof carrierIssueRows>>[number],
  prefix: string | null,
  shipped: ReadonlyMap<string, { version: string | null }>,
  held: ReadonlyMap<string, CarrierHeld>,
) {
  return {
    key: formatIssueRef(prefix, i.seq),
    title: i.title,
    status: i.status,
    spec: isSpecCategory(i.category),
    releaseVersion: i.releaseVersion ?? shipped.get(i.id)?.version ?? null,
    unreleased: i.unreleased,
    failing: held.get(i.id)?.failing ?? [],
    owed: held.get(i.id)?.owed ?? [],
  };
}

/** Each issue a page of feedback names, with the release claiming it and whether it waits for one. */
export function carrierIssueRows(issueIds: readonly string[]) {
  // an issue's row is its own: every project's asks are one read (ISS-1070 r6)
  return rowsPerId('carrierIssueRows', issueIds, carrierRowsOf, (r) => r.id);
}

const SHARED_WAITING_FROM = 40;

const carrierRowsOf = async (issueIds: readonly string[]) => {
  const rows = await db
    .select({
      id: issues.id,
      projectId: issues.projectId,
      seq: issues.issSeq,
      title: issues.title,
      status: issues.status,
      category: issues.category,
      releaseVersion: pipelineRuns.releaseVersion,
    })
    .from(issues)
    .leftJoin(pipelineRuns, eq(pipelineRuns.id, issues.releaseBatchRunId))
    .where(inIds(issues.id, issueIds));
  const unreleased = await unreleasedAmong(rows.filter((r) => r.status === 'closed'));
  return rows.map((r) => ({ ...r, unreleased: unreleased.has(r.id) }));
};

async function unreleasedAmong(
  closed: readonly { id: string; projectId: string }[],
): Promise<ReadonlySet<string>> {
  if (closed.length === 0) return new Set();
  if (closed.length < SHARED_WAITING_FROM) {
    const rows = await db
      .select({ id: issues.id })
      .from(issues)
      .where(
        and(
          inArray(
            issues.id,
            closed.map((r) => r.id),
          ),
          closedUnreleasedSql(sql`${issues}`),
        ),
      );
    return new Set(rows.map((r) => r.id));
  }
  const waiting = await Promise.all([...new Set(closed.map((r) => r.projectId))].map(waitingRows));
  return new Set(waiting.flat().flatMap((r) => (r.status === 'closed' ? [r.id] : [])));
}

/** The keys of an issue route's carriers closed met in scope that no shipped release holds yet. */
export function unreleasedCarrierKeys(
  carrierIds: readonly string[],
  carriers: ReadonlyMap<string, { key: string; unreleased: boolean }>,
): ReadonlySet<string> {
  return new Set(
    carrierIds.flatMap((id) => {
      const issue = carriers.get(id);
      return issue?.unreleased ? [issue.key] : [];
    }),
  );
}

/**
 * What a planned item still waits on: an issue route's carriers not yet closed or dropped, and those
 * closed that still wait for their release (`unreleased`); any other route's one carrier.
 */
export function owedCarriers(
  route: FeedbackRouteView | null,
  unreleased: ReadonlySet<string>,
): FeedbackCarrierView[] {
  if (!route) return [];
  if (route.route !== 'issue') return route.carriers;
  const finished: readonly (string | null)[] = ISSUE_TERMINAL_STATUSES;
  return route.carriers.filter(
    (c) => !finished.includes(c.status) || (c.key !== null && unreleased.has(c.key)),
  );
}

/**
 * The cut release an item's owed carriers wait on: the first one's, where a cut release carries every
 * one of them; null where any is in none, so the item still waits on the cut (ISS-1295).
 */
export function carrierRunOf(
  carrierIds: readonly string[],
  owed: readonly FeedbackCarrierView[],
  issues: ReadonlyMap<string, { key: string }>,
  runs: ReadonlyMap<string, CarryingRelease>,
): CarryingRelease | null {
  const keys = new Set(owed.map((c) => c.key));
  const owedIds = carrierIds.filter((id) => keys.has(issues.get(id)?.key ?? null));
  const carried = owedIds.flatMap((id) => runs.get(id) ?? []);
  return owedIds.length > 0 && carried.length === owedIds.length ? (carried[0] ?? null) : null;
}

/** A carrier's live criteria by their latest verdict: `fail` (ISS-1159) and `skipped`, owed live (ISS-1234). */
export interface CarrierHeld {
  failing: number[];
  owed: number[];
}

/**
 * The numbers of each issue's live criteria whose latest verdict is `fail` (ISS-1159): a carrier that
 * shipped with one does not resolve the item it carries; and `skipped` (ISS-1234: agenfold FB-283 was
 * verified by ship while its carrier's c3 was owed a live verdict): one held so is not verified by
 * ship. Asked only for the carriers that would otherwise resolve an item (`list-read.ts:linkedOf`),
 * and every project's asks are one statement (`db/read-memo.ts:memoizedPerId`), so the shell's reads
 * stay within their buffer ceilings.
 */
export function heldCriteriaOf(issueIds: readonly string[]) {
  return memoizedPerId('feedbackCarrierHeld', issueIds, async (some) => {
    // the column named with its table: drizzle prints a select field's column bare, which inside the
    // subquery would read criterion_verdicts' own id
    const latest = sql<string>`(SELECT v.verdict FROM criterion_verdicts v WHERE v.criterion_id = "issue_criteria"."id"
                ORDER BY v.created_at DESC LIMIT 1)`;
    const rows = await db
      .select({ issueId: issueCriteria.issueId, n: issueCriteria.n, verdict: latest })
      .from(issueCriteria)
      .where(
        and(
          inIds(issueCriteria.issueId, some),
          isNull(issueCriteria.retiredAt),
          sql`${latest} IN ('fail', 'skipped')`,
        ),
      )
      .orderBy(issueCriteria.n);
    const held = new Map<string, CarrierHeld>(some.map((id) => [id, { failing: [], owed: [] }]));
    for (const r of rows) {
      const h = held.get(r.issueId);
      if (h) (r.verdict === 'fail' ? h.failing : h.owed).push(r.n);
    }
    return held;
  });
}

/**
 * The carriers whose failing criteria an item's phase reads (ISS-1159): those of a triaged issue-routed
 * item every carrier of which is closed and released, which would otherwise read resolved.
 */
export function shippedCarriersOfTriaged(
  rows: readonly Pick<Row, 'id' | 'status' | 'route'>[],
  routeIssues: ReadonlyMap<string, string[]>,
  issueRows: readonly { id: string; status: string; unreleased: boolean }[],
): string[] {
  const byId = new Map(issueRows.map((i) => [i.id, i]));
  const shipped = rows.flatMap((r) => {
    if (r.status !== 'triaged' || r.route !== 'issue') return [];
    const carrying = (routeIssues.get(r.id) ?? []).flatMap((id) => {
      const issue = byId.get(id);
      return issue && issue.status !== 'dropped' ? [issue] : [];
    });
    return carrying.every((i) => i.status === 'closed' && !i.unreleased)
      ? carrying.map((i) => i.id)
      : [];
  });
  return [...new Set(shipped)];
}
