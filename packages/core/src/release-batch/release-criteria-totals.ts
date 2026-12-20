import type {
  ReleaseCriteriaTotals,
  ReleaseCriterionView,
  ReleaseProof,
} from '@forge/contracts/releases';

// A release's criteria counted by the verified rule, split from `release-view.ts` (its turn) for size.

/** One criterion as the release counts it (`release-facts.ts:criteriaAt`). */
export type CountedCriterion = Pick<ReleaseCriterionView, 'standing' | 'proven'>;

/** Standings judged and not proven: a pass the verified rule does not count, or one an owner's
 *  decision accepts on another proof (REQ-36 BC-22), which owes no live verdict. */
const judgedUnproven = (c: CountedCriterion) =>
  !c.proven && (c.standing === 'pass' || c.standing === 'accepted');

/** A fail or a short: judged and not met. A short holds an issue's close as a fail does
 *  (`issues/close-live-unmet.ts:liveUnmetFault`, ISS-1742), so the feed counts it as failing (ISS-1989). */
const judgedUnmet = (c: CountedCriterion) =>
  !c.proven && (c.standing === 'fail' || c.standing === 'short');

/**
 * A release's, or one issue's, criteria counted by the verified rule (contracts `verified-rule.ts:verifiedOf`):
 * proven only where `criteriaAt` read it proven; a fail or a short failing (ISS-1989: a short is not
 * verified, as the close guard holds it); a pass it did not count, or one accepted on a decision,
 * judged and unproven; anything else (no verdict, skipped, unresolved) open.
 */
export function totalsOf(criteria: readonly CountedCriterion[]): ReleaseCriteriaTotals {
  const proven = criteria.filter((c) => c.proven).length;
  const failing = criteria.filter(judgedUnmet).length;
  const unproven = criteria.filter(judgedUnproven).length;
  return {
    proven,
    failing,
    open: criteria.length - proven - failing - unproven,
    unproven,
    total: criteria.length,
  };
}

export function sumTotals(list: readonly ReleaseCriteriaTotals[]): ReleaseCriteriaTotals {
  return list.reduce(
    (a, t) => ({
      proven: a.proven + t.proven,
      failing: a.failing + t.failing,
      open: a.open + t.open,
      unproven: a.unproven + t.unproven,
      total: a.total + t.total,
    }),
    { proven: 0, failing: 0, open: 0, unproven: 0, total: 0 },
  );
}

/**
 * ISS-1218: where every criterion still open stands `skipped` (no route to judge it), what each skip
 * names missing; null where any open one has no verdict at the build, a fail stands, or none is open.
 * One accepted on a decision is not open (ISS-1223), so the skips beside it still say the wait.
 */
export function unreachedOf(
  criteria: readonly (CountedCriterion & Pick<ReleaseCriterionView, 'reason'>)[],
): string[] | null {
  const open = criteria.filter((c) => !c.proven && !judgedUnproven(c));
  if (open.length === 0 || open.some((c) => c.standing !== 'skipped')) return null;
  return open.map((c) => c.reason ?? 'no reason');
}

/**
 * ISS-1837: where every criterion still open is recorded judged after the release (its issue's
 * `judged-after-release` decision, no verdict standing on it); false where any open one is not, a fail
 * or short stands, or none is open. Like `unreachedOf`, a criterion accepted on a decision is not open.
 */
export function afterReleaseOnlyOf(
  criteria: readonly (CountedCriterion & Pick<ReleaseCriterionView, 'afterRelease'>)[],
): boolean {
  const open = criteria.filter((c) => !c.proven && !judgedUnproven(c));
  return open.length > 0 && open.every((c) => c.afterRelease === true && !judgedUnmet(c));
}

export function proofOf(t: ReleaseCriteriaTotals): ReleaseProof {
  if (t.total === 0) return 'unrecorded';
  if (t.failing > 0) return 'failing';
  if (t.open > 0) return 'open';
  return t.unproven > 0 ? 'unproven' : 'proven';
}
