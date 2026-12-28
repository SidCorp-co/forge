import { agrees } from '../lib/plural.js';
import type { OwnerWaitOwed } from './ports.js';

const HELD_NAMED_MAX = 3;

const caseOf = (o: OwnerWaitOwed) =>
  o.wait.startsWith('case:') ? o.wait.slice('case:'.length) : null;

const READ_A_CASE_FIRST = ` For a wait that is a case, read its log first (\`forge-runner api cases/<caseId>\`): where later events overtook it, do not raise it but record that, which takes it off these lists with no post (\`forge-runner api cases/<caseId>/messages -X POST -d '{"as":"master","body":"<what overtook it>","overtaken":{"evidence":"<issue, release, sha or log entry>"}}'\`).`;

const owesOf = (o: OwnerWaitOwed) => (o.owes.length ? o.owes.join(', ') : 'the owner');

export function ownerWaitsToRaiseLine(waits: readonly OwnerWaitOwed[] | undefined): string {
  if (!waits?.length) return '';
  const named = waits.map(
    (o) =>
      `"${o.ask}" (${caseOf(o) ? `case ${caseOf(o)}, ` : ''}${o.link}), on ${owesOf(o)}, told in thread ${o.surfaced.thread} of room ${o.surfaced.rid} at ${o.surfaced.at}, row ${o.surfaced.row}`,
  );
  return ` ${waits.length} wait${agrees(waits.length, '', 's')} on the owner ${agrees(waits.length, 'has', 'have')} stood a day unanswered since his technical thread was told: ${named.join('; ')}.${waits.some(caseOf) ? READ_A_CASE_FIRST : ''} Raise each ${waits.some(caseOf) ? 'still standing ' : ''}once in that thread, in your own words and his language: what is asked, your recommendation and its link (\`forge-runner api projects/<projectId>/support/master-posts -X POST -d '{"thread":"<thread>","rid":"<room>","text":"…","answers":["<row>"]}'\`). Naming the row in \`answers\` records the raise; after it the wait is listed as held on him, and you do not ask a third time. Where you already put it to him in that thread, post nothing: settle the row naming that post (\`forge-runner api projects/<projectId>/support/master-settles -X POST -d '{"rid":"<room>","thread":"<thread>","messages":["<row>"],"answer":"<your post's message id>","reason":"asked already"}'\`; the thread read lists each post's \`message\`), and it is held on him from then on.`;
}

export function ownerWaitsHeldLine(waits: readonly OwnerWaitOwed[] | undefined): string {
  if (!waits?.length) return '';
  const oldest = [...waits].sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
  const named = oldest
    .slice(0, HELD_NAMED_MAX)
    .map(
      (o) =>
        `"${o.ask}" on ${owesOf(o)}, since ${o.since}, asked ${o.raisedAt}${o.raisedBy ? ` by message ${o.raisedBy}` : ''}`,
    );
  const rest = oldest.length - named.length;
  return ` Held on the owner, already asked in his thread: ${waits.length} (${named.join('; ')}${rest > 0 ? `; and ${rest} more` : ''}). List them as held in your pass report; do not ask again.`;
}
