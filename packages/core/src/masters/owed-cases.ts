import { agrees } from '../lib/plural.js';
import type { CaseOwed, CaseUntold } from './ports.js';

/**
 * The cases waiting on this master, or past a follow-up time it holds (ISS-1536 phase 3): a person is
 * behind each, through the room agent, so they come first in the pass. Answered inside the case, never
 * beside it in a room.
 */
export function casesLine(cases: readonly CaseOwed[] | undefined): string {
  if (!cases || cases.length === 0) return '';
  const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
  const named = cases.map(
    (c) =>
      `${c.id} "${c.title}", ${c.why === 'waiting' ? `waiting on you ${minutes(c.sinceMs)} min` : c.why === 'stalled' ? `still on the room agent's seat, unmoved ${Math.round(c.sinceMs / 3_600_000)} h` : 'its follow-up time has come'}${c.due && c.why === 'waiting' ? ', follow-up time past' : ''}`,
  );
  const stalled = cases.some((c) => c.why === 'stalled')
    ? ` A case unmoved on the room agent's seat names in its text a person who was never asked or has not answered in a day: put it again to the one who agreed it, in a place they read, and say in the case who was asked, where and when.`
    : '';
  const onTheirSeat = cases.some((c) => c.why !== 'waiting')
    ? ` A case still waiting on the asker or the room agent moves only by that seat, save one act of yours: where its record shows the wait overtaken (its issues closed, a key rotated, the question answered elsewhere), close the wait with \`"overtaken":{"evidence":"<those records>"}\`; its follow-up clears and it leaves this line.`
    : '';
  return ` Before other work in this pass, ${cases.length} case${agrees(cases.length, '', 's')} ${agrees(cases.length, 'waits', 'wait')} on you (${named.join('; ')}). Read each (\`forge-runner api cases/<caseId>\`), then say in it (\`forge-runner api cases/<caseId>/messages -X POST\`, \`as\` master): answer, ask the room agent, or resolve it with its outcome. Say with \`followUpAt\` when you need time. Where a person waits in a room thread behind it, you tell them there yourself (\`master-posts\`), once, after you have said it in the case.${stalled}${onTheirSeat}`;
}

/** Each resolved case nobody has told its asker about, with the thread to tell them in (ISS-2391). */
export function casesUntoldLine(untold: readonly CaseUntold[] | undefined): string {
  if (!untold || untold.length === 0) return '';
  const named = untold.map(
    (c) => `${c.id} "${c.title}": thread ${c.thread} of room ${c.rid}, their message ${c.message}`,
  );
  return ` ${untold.length} case${agrees(untold.length, ' is', 's are')} resolved and ${agrees(untold.length, 'its asker was', 'their askers were')} not told (${named.join('; ')}): read each (\`forge-runner api cases/<caseId>\`), then tell them in that thread what it came to, once, in your own words (\`forge-runner api projects/<projectId>/support/master-posts -X POST -d '{"thread":"<thread>","rid":"<room>","text":"…"}'\`); your post there takes the case off this line.`;
}
