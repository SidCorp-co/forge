import type { Admissible } from './owed.js';

/**
 * The admissible issues no decision of the master holds off the line (ISS-1297). A hold that names
 * a condition, no date, ends only by the master settling it, and a project whose master was retired
 * (or never placed) because this read found nothing owed has none to settle it: such a hold never
 * withholds a critical or high issue, which Activity lists as next and a master must be placed for
 * (ISS-1706). A dated hold ends by itself and still holds until its date.
 */
export function admissibleNotHeld(
  items: Admissible[],
  standings: { heldIssues: ReadonlySet<string>; conditionHeldIssues: ReadonlySet<string> },
): Admissible[] {
  return items.filter(
    (a) =>
      !standings.heldIssues.has(a.issueId) ||
      (standings.conditionHeldIssues.has(a.issueId) &&
        (a.priority === 'critical' || a.priority === 'high')),
  );
}
