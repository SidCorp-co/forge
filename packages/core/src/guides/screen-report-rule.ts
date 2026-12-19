// The one rule for reporting a screen matter to a person (REQ-135, owner 2026-12-19): said in these
// words by the master skill, the room agent's brief and every guide that teaches reporting, and
// pinned by `screen-report-rule.test.ts` so a text that drops or rewords it goes red by name.
// Agents are taught it and given the marking tools (`forge-runner box mark`, support.look { mark });
// core refuses nothing on their behalf.

export const SCREEN_REPORT_RULE =
  'A screen matter is shown, not described: attach a screenshot with the spot marked (a circle, box or arrow), a change across states or steps as a short image sequence with each frame labelled, and write beside it at most three short lines with no pixel numbers, except one the person must decide.';

/** How an agent marks a shot it took on a box; the room agent marks through its look. */
export const MARK_A_BOX_SHOT =
  "Mark the spot on a box's page before you `screenshot` it: `forge-runner box mark <box> --shape circle|box|arrow --selector '<css>' --label '<few words>'` (or `--at x,y,w,h`), then `--clear` before the next frame.";
