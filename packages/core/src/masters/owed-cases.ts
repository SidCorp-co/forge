import { agrees } from '../lib/plural.js';
import type { CaseOwed } from './ports.js';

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
      `${c.id} "${c.title}", ${c.why === 'waiting' ? `waiting on you ${minutes(c.sinceMs)} min` : 'its follow-up time has come'}${c.due && c.why === 'waiting' ? ', follow-up time past' : ''}`,
  );
  return ` Before other work in this pass, ${cases.length} case${agrees(cases.length, '', 's')} ${agrees(cases.length, 'waits', 'wait')} on you (${named.join('; ')}). Read each (\`forge-runner api cases/<caseId>\`), then say in it (\`forge-runner api cases/<caseId>/messages -X POST\`, \`as\` master): answer, ask the room agent, or resolve it with its outcome. Say with \`followUpAt\` when you need time. The room agent reads your answer in the case; where its turn has ended and a person waits in a thread, hand its bot the facts for that thread with master-tells, and never post beside the case.`;
}
