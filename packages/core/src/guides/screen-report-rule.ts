// The one rule for reporting a screen matter to a person (REQ-135, owner 2026-12-19): said in these
// words by the master skill, the room agent's brief and every guide that teaches reporting, and
// pinned by `screen-report-rule.test.ts` so a text that drops or rewords it goes red by name.
// Agents are taught it and given the marking tools (`forge-runner box mark`, support.look { mark });
// core refuses nothing on their behalf.

export const SCREEN_REPORT_RULE =
  "A screen matter is shown, not described: attach 1 to 3 screenshots taken at the width the problem appears at, then cropped to at most 1200 px wide around the spot with a little context (PNG at css scale), with the spot marked (a circle, box or arrow); mask personal data (names, phones, emails, amounts tied to a person) unless it is seeded sample data, and never post a shot with a production person's data unmasked; show a fix as two separate images, Before then After, with the same viewport and crop, each labelled, and a change across steps as an ordered image sequence with each frame labelled; caption the page and the viewport by device class (phone, tablet or desktop), and write at most three short lines, what is wrong or what changed and the one decision asked, with no pixel numbers unless they must pick one.";
