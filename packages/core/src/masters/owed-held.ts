import type { Admissible } from './owed.js';
import { readPassedOver } from './passed-over.js';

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

/** What the gates passed: every issue they listed, and those a decision of the master then held off (ISS-1888). */
export function passedOf(listed: Admissible[], notHeld: Admissible[]) {
  const kept = new Set(notHeld.map((a) => a.issueId));
  return {
    heldByDecision: listed.filter((a) => !kept.has(a.issueId)),
    listed: new Set(listed.map((a) => a.issueId)),
  };
}

/** The line a master is handed: the rows no decision holds off, each marked where a pass ended over it (ISS-1706). */
export async function lineOf(
  projectId: string,
  items: Admissible[],
  standings: Parameters<typeof admissibleNotHeld>[1],
) {
  const heldOff = admissibleNotHeld(items, standings);
  const silent = new Set((await readPassedOver(projectId, heldOff)).map((a) => a.issueId));
  const admissibleNow = heldOff.map(
    (a): Admissible => (silent.has(a.issueId) ? { ...a, passedOver: true } : a),
  );
  return { heldOff, admissibleNow };
}
