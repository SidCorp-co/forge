// The one rule for reporting a screen matter to a person (REQ-135, owner 2026-12-19): said in these
// words by the master skill, the room agent's brief and every guide that teaches reporting, and
// pinned by `screen-report-rule.test.ts` so a text that drops or rewords it goes red by name.
// Agents are taught it and given the marking tools (`forge-runner box mark`, support.look { mark });
// core refuses nothing on their behalf.

export const SCREEN_REPORT_RULE =
  'A screen matter is shown, not described: attach 1 to 3 screenshots taken at the size the matter concerns, the viewport named (PNG at css scale, at most 1200 px wide) with the spot marked (a circle, box or arrow) and personal data masked (names, phones, emails, amounts tied to a person) unless it is the point; show a fix as two separate images, Before then After, with the same viewport and crop, each labelled, and a change across steps as an ordered image sequence with each frame labelled; write beside them at most three short lines with no pixel numbers, except one the person must decide.';

/** How an agent marks a shot it took on a box; the room agent marks through its look. */
export const MARK_A_BOX_SHOT =
  "Mark the spot on a box's page before you `screenshot` it: `forge-runner box mark <box> --shape circle|box|arrow --selector '<css>' --label '<few words>'` (or `--at x,y,w,h`), and blur each person's data with `--mask '<css>'` (repeat it), then `--clear` before the next frame; take the shot at a viewport up to 1200 wide (`set viewport 390 844`, or `1200 800`), never a wider one.";
