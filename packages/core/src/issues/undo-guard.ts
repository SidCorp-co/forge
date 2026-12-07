// The guard on the undo of a wrongful close or reopen (ISS-1653), bound to the issue machine's
// `undone` guard and to the `fail_routed` edge's reopen → closed move by `transition-guards.ts`.

import { quote } from './transition-faults.js';
import type { GuardContext, GuardFault } from './transition-guards.js';

/** The wrongful move the undo door takes back: a close, or a reopen. */
export type UndoAct = 'close' | 'reopen';

/**
 * Null where the undo may go: it came through the undo door as `want`, a reopen's came from `closed`,
 * and the caller is the run that held the issue or an admin (`holderFault`, the holder guard's own).
 * The merge mark and the release notes are never touched by the move.
 */
export async function undoFault(
  ctx: GuardContext,
  act: UndoAct | undefined,
  want: UndoAct,
  holderFault: () => Promise<GuardFault | null>,
): Promise<GuardFault | null> {
  const from = ctx.facts.failReturn?.reopenedFrom ?? null;
  if (act !== want) {
    return {
      code: 'UNDO_ONLY_BY_ACT',
      detail: `${quote(ctx.from)} → ${quote(ctx.to)} is the way back from a wrongful ${want}, and only the undo act makes it: \`POST /api/issues/${ctx.issue.id}/undo\` with { "act": "${want}", "reason": <why it was wrong> }. The transition door does not take it.`,
      details: { from: ctx.from, to: ctx.to, act: want },
    };
  }
  if (want === 'reopen' && from !== 'closed') {
    const came = from
      ? `this one's latest reopen came from ${quote(from)}`
      : 'nothing reopened this issue from `awaiting_release` or `closed`';
    return {
      code: 'UNDO_NOT_REOPENED_FROM_CLOSE',
      detail: `only a reopen of a \`closed\` issue is undone back to \`closed\`, and ${came}. Work it from \`reopen\`: claim it to \`in_progress\`.`,
      details: { from: ctx.from, to: ctx.to, reopenedFrom: from },
    };
  }
  return holderFault();
}

/** The notice the undo's move posts on the issue. */
export const undoNote = (act: UndoAct, to: string): string =>
  `The ${act} was undone: the issue is back at \`${to}\`, its merge mark and release notes kept.`;
