import type { HoldOff } from '../devices/index.js';
import type { Admissible } from './owed.js';
import { readPassedOver } from './passed-over.js';
import type { IssueHold } from './ports.js';

type Standings = {
  heldIssues: ReadonlySet<string>;
  conditionHeldIssues: ReadonlySet<string>;
  holds?: ReadonlyMap<string, IssueHold>;
};

/** What ends a hold, as the master reads it on the issue. */
export const holdEnds = (h: IssueHold): string =>
  h.until ? `until ${h.until}` : h.condition ? `while ${h.condition}` : 'with no end named';

/** The priorities a hold never withholds: a critical issue always, a high one where only a condition holds it. */
const KEPT_BY_DATED_HOLD = ['critical'];
const KEPT_BY_CONDITION_HOLD = ['critical', 'high'];

/**
 * The one rule `admissibleNotHeld` applies, as the groups the admissible read applies before its limit
 * (ISS-1890): held by a date, kept where critical; held by a condition, kept where critical or high.
 */
export function holdOffOf(standings: Standings): HoldOff {
  const condition = [...standings.conditionHeldIssues];
  const dated = [...standings.heldIssues].filter((id) => !standings.conditionHeldIssues.has(id));
  return [
    { ids: dated, keeps: KEPT_BY_DATED_HOLD },
    { ids: condition, keeps: KEPT_BY_CONDITION_HOLD },
  ];
}

/**
 * The admissible issues no decision of the master holds off the line (ISS-1297). A critical issue is
 * never withheld by a hold, dated or conditional: a reason that has gone (its blocker closed) must not
 * hide it for a day, so it stays listed with the hold shown on it as a note (ISS-1888). A hold that names
 * a condition, no date, ends only by the master settling it, and a project whose master was retired
 * (or never placed) because this read found nothing owed has none to settle it: such a hold never
 * withholds a high issue either (ISS-1706). A dated hold on a high or lower issue ends by itself and
 * still holds until its date.
 */
export function admissibleNotHeld(items: Admissible[], standings: Standings): Admissible[] {
  return items.filter((a) => {
    if (!standings.heldIssues.has(a.issueId)) return true;
    const keeps = standings.conditionHeldIssues.has(a.issueId)
      ? KEPT_BY_CONDITION_HOLD
      : KEPT_BY_DATED_HOLD;
    return keeps.includes(a.priority ?? '');
  });
}

/** Each listed issue a decision holds, with the note that says so: the hold shown on a row the line keeps. */
export function holdNotes(items: Admissible[], standings: Standings): Admissible[] {
  return items.map((a) => {
    const hold = standings.heldIssues.has(a.issueId) ? standings.holds?.get(a.issueId) : undefined;
    return hold
      ? {
          ...a,
          holdNote: `your decision on it${hold.decision ? ` ("${hold.decision}")` : ''} holds it ${holdEnds(hold)}, but it is ${a.priority}, so it stays on the line: read that decision, and if its reason has gone, supersede it`,
        }
      : a;
  });
}

/**
 * What the gates passed: the issues the read listed (a decision's holds already applied before its
 * limit, ISS-1890), and those a decision of the master held off, which the read returned apart (ISS-1888).
 * `listed` names both, so the withheld read never calls a held issue unlisted.
 */
export function passedOf(
  listed: Admissible[],
  heldOff: Admissible[],
  holds: ReadonlyMap<string, IssueHold> | undefined,
) {
  const kept = new Set(listed.map((a) => a.issueId));
  const heldByDecision = heldOff.filter((a) => !kept.has(a.issueId));
  return {
    heldByDecision,
    listed: new Set([...kept, ...heldByDecision.map((a) => a.issueId)]),
    holds: holds ?? new Map<string, IssueHold>(),
  };
}

/** The line a master is handed: the rows no decision holds off, each marked where a pass ended over it (ISS-1706). */
export async function lineOf(projectId: string, items: Admissible[], standings: Standings) {
  const heldOff = holdNotes(admissibleNotHeld(items, standings), standings);
  const silent = new Set((await readPassedOver(projectId, heldOff)).map((a) => a.issueId));
  const admissibleNow = heldOff.map(
    (a): Admissible => (silent.has(a.issueId) ? { ...a, passedOver: true } : a),
  );
  return { heldOff, admissibleNow };
}

const HELD_NAMED = 20;

/** The sentence a retire carries where decisions hold issues off an empty line: no master is ever idle with the cause unsaid (ISS-1888). */
export function heldBecause(passed: ReturnType<typeof passedOf>): string {
  const held = passed.heldByDecision.slice(0, HELD_NAMED).map((a) => {
    const hold = passed.holds.get(a.issueId);
    return `${a.issueKey ?? a.issueId}${hold ? ` ${holdEnds(hold)}` : ''}`;
  });
  const more = passed.heldByDecision.length - held.length;
  return held.length === 0
    ? ''
    : `Not idle for want of work: a decision of the master holds ${held.join('; ')}${more > 0 ? ` and ${more} more` : ''} off the line, and each returns when its date passes or a later decision supersedes it.`;
}
