// The admissible issues a direct pass is asked to build, named on the pass itself (ISS-1224, extra
// fix). A direct pass is typed with the fixed order and what is owed; the admissible issues moved
// only the digest that decides whether to wake, so ISS-1224, created at `open` through the REST
// API, woke its master for five hours (07:09Z to 12:07Z on 2026-11-12) on passes that never said
// which issue. A dispatching pass reads the board by the dispatch method's wave and is left as it is.
//
// ISS-1297 (FB-720): while every run slot of the project is in use, a build or a pass-over of each
// row was asked every pass, though the box refuses each declare RUN_SLOT_UNAVAILABLE; the line says
// the wait once instead. A row a decision holds is listed apart, with its hold (`masters/owed-held.ts:withHolds`).

import { readSlotHolders, readSubagentSlots, URGENT_PRIORITIES } from '../devices/index.js';
import { DATE_ONLY_WORDS } from '../issues/index.js';
import { agrees } from '../lib/plural.js';
import { watchWords } from './hold-watch.js';
import { holdEnds } from './owed-held.js';
import type { IssueHold } from './ports.js';

/** The fields of an admissible issue the line names (`devices/admissible.ts:AdmissibleIssue`). */
export interface AdmissibleNamed {
  issueId: string;
  issueKey: string | null;
  priority: string | null;
  /** The last pass left it in silence: admissible, nothing dispatched, no decision on it (ISS-1706). */
  passedOver?: true;
  /** A decision of the master holds it: the row is listed with the hold as data, not offered to build (`masters/owed-held.ts:withHolds`, ISS-1893). */
  hold?: IssueHold;
}

/** The project's run slots on its master's box now (`devices/run-slots-read.ts:readSubagentSlots`). */
export interface RunSlotsNow {
  held: number;
  inUse: number;
  holders?: Awaited<ReturnType<typeof readSlotHolders>>;
}

// a full or unknown reading is counted again, as the declare door counts it (ISS-2284)
export async function runSlotsOf(deviceId: string, projectId: string): Promise<RunSlotsNow> {
  const known = await readSubagentSlots(deviceId, projectId);
  if (known && !slotsFull(known)) return known;
  const holders = await readSlotHolders(deviceId, projectId);
  const inUse = holders.standing + holders.unlisted.length + holders.jobs;
  return { held: known?.held ?? 1, inUse, holders };
}

const HOLDERS_NAMED = 20;

function holderWords(slots: RunSlotsNow): string {
  const h = slots.holders;
  if (!h || (h.jobs === 0 && h.unlisted.length === 0)) return '';
  const named = h.unlisted.slice(0, HOLDERS_NAMED).map((u) => `"${u.name}" (${u.run})`);
  const more = h.unlisted.length - named.length;
  const parts = [
    `${h.standing} run(s) standing`,
    h.jobs > 0 ? `${h.jobs} steward job(s) of this box queued or out` : null,
    h.unlisted.length > 0
      ? `${h.unlisted.length} run session(s) still running on this box that runs/standing does not list: ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
      : null,
  ].filter(Boolean);
  return ` (${parts.join('; ')})`;
}

/** How many a pass names by key; the rest are counted, never dropped in silence. */
const NAMED = 5;

/** Every slot the project holds is in use, so a run declare is refused RUN_SLOT_UNAVAILABLE now. */
export const slotsFull = (slots: RunSlotsNow): boolean => slots.inUse >= slots.held;

/**
 * The sentence naming the admissible issues in the order to take them, then the rows a decision of the
 * master holds, each with its hold as data; empty when there are none. A held row is never offered to
 * build: it is the master's own decision to read this pass (ISS-1893).
 */
export function admissibleLine(admissible: readonly AdmissibleNamed[], slots: RunSlotsNow): string {
  const toTake = admissible.filter((a) => !a.hold);
  const held = admissible.filter((a) => a.hold);
  return (
    (toTake.length > 0 ? admissibleRows(toTake, slots) + silenceLine(toTake) : '') + heldLine(held)
  );
}

const holdWords = (a: AdmissibleNamed): string => {
  const h = a.hold;
  if (!h) return '';
  const said = [
    h.decision ? `decision "${h.decision}"` : 'no decision text',
    h.why ? `why "${h.why}"` : null,
    holdEnds(h),
    watchWords(h),
    h.by ? `by ${h.by}` : null,
  ].filter(Boolean);
  return `${a.issueKey ?? a.issueId} ${a.issueId}${a.priority ? ` (${a.priority})` : ''}: ${said.join(', ')}`;
};

export const WATCHED =
  'A hold whose condition names what it waits on in a form Forge reads waits on that, and you are not woken for it before: a release of this project by its version (`0.28.0 shipped or aborted`) until it ships, lands, fails or is aborted; `question <id> answered`; `case <id> due`, its follow-up time; `variable <KEY> set` on this project, or `variable <KEY> set in <environment>` for one environment; `secret <scope>/<name> stored`, by its name alone; `merge request <number> merged` (also lapsed by its closing unmerged), or `branch <name> moves from <commit>`, read on the source host. Name several with `or`: the first to happen lapses the hold, and its row is yours to take again.';

/** How many held rows a line spells out; the rest are counted, each still on the line. */
const HELD_NAMED = 20;

/** The issues a decision of the master holds stay on the line as data, so a hold whose reason has gone is read each pass, never obeyed unseen. */
function heldLine(held: readonly AdmissibleNamed[]): string {
  if (held.length === 0) return '';
  const named = held.slice(0, HELD_NAMED).map(holdWords);
  const more =
    held.length > HELD_NAMED ? `, and ${held.length - HELD_NAMED} more held the same way` : '';
  return ` ${held.length} open issue${agrees(held.length, ' is', 's are')} held by your own decision and stay${agrees(held.length, 's', '')} on your line (${named.join('; ')}${more}). Read each hold now: one whose reason stands, its date still to come, needs no new record. Where the reason has gone, supersede it with a new decision (a new date or a new reason) that says again whom or what it waits on (\`waits on <who>\`, or \`${DATE_ONLY_WORDS}\`), since only the newest decision is read (\`forge-runner api issues/<id>/events -X POST\`); or park the issue with the person it waits on, or drop it. ${WATCHED}`;
}

/** A critical or high issue the last pass ended over without a run or a decision is named, so the next pass takes it or says why not. */
function silenceLine(admissible: readonly AdmissibleNamed[]): string {
  const silent = admissible.filter((a) => a.passedOver).map((a) => a.issueKey ?? a.issueId);
  if (silent.length === 0) return '';
  return ` Your last pass ended with ${silent.join(', ')} admissible and urgent, and no pass has declared a run or recorded a decision on ${agrees(silent.length, 'it', 'them')} since ${agrees(silent.length, 'it', 'they')} became ready: declare ${agrees(silent.length, 'it', 'each')} now, or record on the issue why you pass ${agrees(silent.length, 'it', 'it')} over (\`forge-runner api issues/<id>/events -X POST\`, a decision with its why and a date to come); a pass over an urgent issue left unsaid is read as one that was never looked at.`;
}

function admissibleRows(admissible: readonly AdmissibleNamed[], slots: RunSlotsNow): string {
  const n = admissible.length;
  const them = agrees(n, 'it', 'them');
  const more = n > NAMED ? `, and ${n - NAMED} more after them` : '';
  if (slotsFull(slots)) {
    const keys = admissible.slice(0, NAMED).map((a) => a.issueKey ?? a.issueId);
    // a critical or high one is lent one run past the slots at its declare (ISS-1420), so it is not left to wait
    const urgent = admissible
      .filter((a) => URGENT_PRIORITIES.has(a.priority ?? ''))
      .map((a) => a.issueKey ?? a.issueId);
    const lend =
      urgent.length > 0
        ? ` Declare ${urgent.slice(0, NAMED).join(', ')} now: a critical or high issue is lent one run past the slots while the box has room.`
        : '';
    return ` ${n} admissible issue${agrees(n, '', 's')} ${agrees(n, 'waits', 'wait')} for a run slot, all ${slots.held} of the project's in use${holderWords(slots)}: ${keys.join(', ')}${more}. Build none and record no pass-over for ${them}; the pass after one of your runs closes names ${them} to take.${lend}`;
  }
  const named = admissible
    .slice(0, NAMED)
    .map((a) => `${a.issueKey ?? a.issueId} ${a.issueId}${a.priority ? ` (${a.priority})` : ''}`);
  return ` ${n} admissible issue${agrees(n, ' is', 's are')} open for you to build, in the order to take ${them}: ${named.join('; ')}${more}. Take ${them} top-down into the batch, or record on the issue why you pass ${agrees(n, 'it', 'one')} over (a decision with a date to come or a condition marks it held, and it stays listed with that hold). ${WATCHED}`;
}
