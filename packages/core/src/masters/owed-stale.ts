import { agrees } from '../lib/plural.js';
import type { StaleWorkOwed } from './ports.js';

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
