import { guideCall } from '../guides/index.js';
import { agrees } from '../lib/plural.js';
import type { Owed } from './owed.js';
import { mergeFiledLine, wedgeLandedLine } from './owed-wedge.js';
import type { FilingOwed, MarkOwed } from './ports.js';

/** Landed work nothing holds: no status moves by itself, so the master makes the move its run did not. */
export function landedWorkLine(all: Owed['landedWork']): string {
  const filed = all.filter((l) => l.status === 'open');
  const landed = all.filter((l) => l.status === 'in_progress');
  return wedgeLandedLine(landed) + mergeFiledLine(filed);
}

/** ISS-774: what the host reported merged and no Forge record carries; Forge writes neither, the master does. */
export function mergesLine(marks: MarkOwed[], filings: FilingOwed[]): string {
  let line = '';
  if (marks.length > 0) {
    const keys = marks.map((m) => `${m.key} ${m.issueId}: !${m.number} at ${m.commit}`);
    line += ` ${marks.length} issue${agrees(marks.length, '', 's')} ${agrees(marks.length, 'was', 'were')} delivered by a change request the host reports merged, and no merged mark records ${agrees(marks.length, 'it', 'them')} (${keys.join('; ')}): Forge does not write a mark from the host's report. Check the merge is this issue's work, then mark it (\`forge-runner api issues/<id>/merge -X POST -d '{"commit":"<sha>","target":"<branch>"}'\`), as \`${guideCall('issue-flow')}\` (Land, mark, move) says; where its run still holds it, the run marks it.`;
  }
  if (filings.length > 0) {
    const merges = filings.map((f) => `!${f.number} at ${f.commit} "${f.title}"`);
    line += ` ${filings.length} merge${agrees(filings.length, '', 's')} into the default branch name${agrees(filings.length, 's', '')} no issue (${merges.join('; ')}), and this project's gate profile lets code come first (gate issue_before_code off): file the issue for each merge (\`forge-runner api projects/<projectId>/issues -X POST\`) with the title and release note it ships under, then mark it merged at that commit (\`forge-runner api issues/<id>/merge -X POST -d '{"commit":"<sha>","target":"<branch>"}'\`), as \`${guideCall('issue-flow')}\` (Land, mark, move) says. The mark takes a merge listed here as the landing of the one issue of this project that answers it, though its commit names no issue, and that mark answers this; a merge that ages out of this list while its filing is in flight is still taken. Once a release has shipped that merge, record it on that release (\`forge-runner api projects/<projectId>/shipped-in-records -X POST -d '{"issueId":"<id>","version":"<version>","evidence":"<git>"}'\`), which checks the release's commit contains it and closes the issue from \`draft\`. Where a merge's commit names an issue after all, that issue's mark answers it instead: a commit naming one issue is never another's landing.`;
  }
  return line;
}
