import { guideCall } from '../guides/index.js';
import { agrees } from '../lib/plural.js';
import type { Owed } from './owed.js';

const method = (slug: Parameters<typeof guideCall>[0]) => `\`${guideCall(slug)}\``;

/** Unlanded work nothing holds: the wedge pass moved none of it, so whether it is held or lost is the master's call. */
export function wedgedWorkLine(wedged: Owed['wedgedWork']): string {
  if (wedged.length === 0) return '';
  const keys = wedged.map((w) => `${w.key} ${w.issueId} since ${w.since}`);
  return ` ${wedged.length} issue${agrees(wedged.length, ' sits', 's sit')} at \`in_progress\` with no job, run or live lease on ${agrees(wedged.length, 'it', 'them')} and no landing (${keys.join('; ')}): the reconciler moved none of ${agrees(wedged.length, 'it', 'them')}. Decide each: hand it back for the next dispatch (\`forge-runner api issues/<id>/transition -X POST -d '{"toStatus":"open","recovery":true,"reason":"<why>"}'\`), hold it (\`forge-runner api issues/<id>/transition -X POST -d '{"toStatus":"on_hold","reason":"<why, and what ends the hold>"}'\`; "no browser" is no why: a box is the browser, ${method('boxes')}), or claim it and carry it on; a run working it renews its lease. ${method('pipeline-and-issue-lifecycle')} holds the recovery move.`;
}

export function wedgeLandedLine(landed: Owed['landedWork']): string {
  if (landed.length === 0) return '';
  const keys = landed.map((l) => `${l.key} ${l.issueId}${l.commit ? ` at ${l.commit}` : ''}`);
  return ` ${landed.length} issue${agrees(landed.length, ' sits', 's sit')} at \`in_progress\` with ${agrees(landed.length, 'its', 'their')} work landed and nothing holding ${agrees(landed.length, 'it', 'them')} (${keys.join('; ')}): the reconciler left each there rather than hand it back. Check that the mark is this work, then move it on (\`forge-runner api issues/<id>/transition -X POST -d '{"toStatus":"awaiting_release","reason":"<the commit it landed>"}'\`), as ${method('issue-flow')} (Land, mark, move) says; a mark that is not this work is cleared (\`forge-runner api issues/<id>/merge -X DELETE\`), and the issue is then yours to hand back or carry on.`;
}
