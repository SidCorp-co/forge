import type { HoldOff } from '../devices/index.js';
import type { Admissible } from './owed.js';
import { readPassedOver } from './passed-over.js';
import type { IssueHold } from './ports.js';

type Standings = {
  heldIssues: ReadonlySet<string>;
  holds?: ReadonlyMap<string, IssueHold>;
};

/** What ends a hold, as the master reads it on the issue. */
export const holdEnds = (h: IssueHold): string =>
  h.until ? `until ${h.until}` : h.condition ? `while ${h.condition}` : 'with no end named';

/** A hold read for a row whose decision no longer names one (a parked answer): the row still says it is held. */
const UNNAMED_HOLD: IssueHold = { decision: null, why: '', until: null, condition: null, by: null };

/**
 * The issues the admissible read lists apart from its limit: every one a decision of the master holds,
 * whatever its priority (ISS-1893). A hold never takes an issue off the line; it only says the master
 * decided to wait, and the row carries that decision for the master to read each pass.
 */
export function holdOffOf(standings: Standings): HoldOff {
  return [...standings.heldIssues];
}

/**
 * The master's line: the rows no decision holds, then the rows one holds, each carrying the hold as
 * data (decision, why, until or condition, who). Nothing a hold covers leaves the line (ISS-1893); a hold
 * that has lapsed or been lifted is not in `heldIssues`, so its row is plain admissible.
 */
export function withHolds(
  line: Admissible[],
  held: Admissible[],
  standings: Standings,
): Admissible[] {
  const listed = new Set(line.map((a) => a.issueId));
  const holdOf = (a: Admissible): Admissible => ({
    ...a,
    hold: standings.holds?.get(a.issueId) ?? UNNAMED_HOLD,
  });
  return [...line, ...held.filter((a) => !listed.has(a.issueId)).map(holdOf)];
}

/** The line a master is handed: every open row, each marked where a pass ended over it (ISS-1706). */
export async function lineOf(
  projectId: string,
  line: Admissible[],
  held: Admissible[],
  standings: Standings,
) {
  const items = withHolds(line, held, standings);
  // a held row was decided on: only a row no decision holds can be one a pass left in silence
  const silent = new Set((await readPassedOver(projectId, line)).map((a) => a.issueId));
  const admissibleNow = items.map(
    (a): Admissible => (silent.has(a.issueId) ? { ...a, passedOver: true } : a),
  );
  return { admissibleNow };
}
