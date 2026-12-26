import { agrees } from '../lib/plural.js';
import type { RequestSlipOwed } from './ports.js';

const SLIP_WORDS: Record<RequestSlipOwed['slips'][number], string> = {
  'no-reaction-in-10-min': 'no reaction within 10 minutes',
  'no-result-yet': 'no result after 2 hours',
  'more-than-one-result': 'more than one result',
};

const LISTED_MAX = 10;

export function requestSlipsLine(slips: readonly RequestSlipOwed[] | undefined): string {
  if (!slips?.length) return '';
  const named = slips
    .slice(0, LISTED_MAX)
    .map(
      (s) =>
        `${s.id} in thread ${s.thread} of room ${s.rid} (${s.at}): ${s.slips.map((k) => SLIP_WORDS[k]).join(', ')}`,
    );
  const more = slips.length > LISTED_MAX ? `; and ${slips.length - LISTED_MAX} more` : '';
  return ` ${slips.length} request${agrees(slips.length, '', 's')} in rooms you voice broke the rule "a reaction within 10 minutes, then exactly one result in its thread" (owner 2026-12-04): ${named.join('; ')}${more}. Where a result is still owed, post it in that thread naming the message in \`answers\`; a status line is not a result. Where two went out, say which one stands. A late reaction cannot be taken back: react on each new request within 10 minutes.`;
}
