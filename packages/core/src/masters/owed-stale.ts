import { agrees } from '../lib/plural.js';
import type { StaleWorkOwed, UnaskedWaitOwed } from './ports.js';

/**
 * Unblocked work that sat (REQ-130 BC-2): no status move and no run for 12 hours, nothing
 * blocking it and nobody owed to answer. Core moves none of it; it names each issue and the hours,
 * and the master decides. The owner is told one line per issue at 24 hours, so the clock below that
 * is the master's to stop with a move or a run.
 */
export function staleWorkLine(stale: readonly StaleWorkOwed[] | undefined): string {
  if (!stale || stale.length === 0) return '';
  const named = stale.map((s) => `${s.key} ${s.hours} h at \`${s.status}\`, held by ${s.holder}`);
  return ` ${stale.length} unblocked issue${agrees(stale.length, ' has', 's have')} sat 12 hours or more with no move and no run (${named.join('; ')}): none is blocked and no person owes an answer on it, so each is yours to move now. Take it, or hand it back for the next dispatch, or hold it at \`on_hold\` with the reason and what ends the hold, or, where it waits on a person or a date, record that as a decision naming who and until when (\`reason\` and \`until\`). A comment does not restart the clock; a move or a run does. At 24 hours the owner is told, one line per issue that is still silent.`;
}

/**
 * Rows waiting on a named person nobody asked (REQ-130 BC-8, ISS-2076): a decision says the issue waits
 * on a person, and no question is open with them or answered since. An alarm and a teaching, never a
 * refusal: core moves nothing and asks no one; the master asks, in the same pass.
 */
export function unaskedWaitLine(waits: readonly UnaskedWaitOwed[] | undefined): string {
  if (!waits || waits.length === 0) return '';
  const named = waits.map((w) => `${w.key} on ${w.who}, ${w.hours} h at \`${w.status}\``);
  return ` Rule \`${waits[0]?.rule ?? 'person-wait-unasked'}\`: ${waits.length} issue${agrees(waits.length, ' waits', 's wait')} on a named person and no question has gone to them (${named.join('; ')}). A wait on a person is a question you ask in the same pass: put it to that person in the project's bound owner thread through your master-ask route, as one short question with its options and your recommendation (guide \`room-reply\`), and it stops being silent once it is open. The owner is told at 12 hours of silence; if the issue does not wait on a person, record a decision that says what it does wait on.`;
}
