import { agrees } from '../lib/plural.js';
import type { RequestSlipOwed, RoomAskOwed } from './ports.js';

/** A breach whose message left the owed list, answered or settled, is no work for the pass (ISS-2288 c177). */
export const slipsStillOwed = (
  slips: readonly RequestSlipOwed[],
  asks: readonly RoomAskOwed[],
): RequestSlipOwed[] => {
  const owed = new Set(asks.filter((a) => a.heard && !a.heard.answeredBy).map((a) => a.id));
  return slips.filter((s) => owed.has(s.id));
};

function slipWords(slip: RequestSlipOwed['slips'][number]): string {
  if (slip === 'no-reaction-in-10-min') return 'no reaction within 10 minutes';
  if (slip === 'no-result-yet') return 'no result after 2 hours';
  return 'more than one result';
}

const LISTED_MAX = 10;

export function requestSlipsLine(slips: readonly RequestSlipOwed[] | undefined): string {
  if (!slips?.length) return '';
  const named = slips
    .slice(0, LISTED_MAX)
    .map(
      (s) =>
        `${s.id} in thread ${s.thread} of room ${s.rid} (${s.at}): ${s.slips.map(slipWords).join(', ')}`,
    );
  const more = slips.length > LISTED_MAX ? `; and ${slips.length - LISTED_MAX} more` : '';
  return ` ${slips.length} request${agrees(slips.length, '', 's')} in rooms you voice broke the rule "a reaction within 10 minutes, then exactly one result in its thread" (owner 2026-12-04): ${named.join('; ')}${more}. Whether a result is still owed is read at \`forge-runner api 'projects/<projectId>/support/master-owed?rid=<room>&thread=<thread>'\`, every message now owed to this project: one not on it needs no result from it. Where one is owed, post it in that thread naming the message in \`answers\` (\`support/master-posts\`); a status line is not a result. Where two went out, say which one stands. Your reaction is that post: within 10 minutes of each new request, post naming it in \`answers\`, a promise if the result takes longer.`;
}
