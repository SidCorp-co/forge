// The room agent is handed its project's product debt as owed work (ISS-1544, REQ-115 BC-2): once a
// day to a session, while it is above zero, as a note in the turn like the posting budget
// (`post-budget.ts`). The figures are the counts of `product-debt.ts`; how to backfill and when to ask
// the decider one short choice is taught in the room agent guide ("Product debt"), not here. Core only
// hands the figures over: it blocks no reply, refuses no filing and writes no requirement for the agent.

import { mergeSessionMetadata } from '../agent-sessions/index.js';
import { logger } from '../lib/logger.js';
import { debtLine, type ProductDebt } from './product-debt.js';
import { readProductDebt } from './product-debt-read.js';
import type { RoomRow } from './store.js';

/** The session metadata key holding the day the session was last handed the debt. */
export const DEBT_TOLD_KEY = 'productDebtTold';

const LEAD =
  'Owed work, as facts (the guide section "Product debt" says how to backfill and when to ask the decider): your project holds product debt, work that went on before its requirement was written. It is yours to bring to zero, in the gaps between answers, and it blocks nothing: the fast route stays open. project.product_debt { projectId } lists each item it counts, oldest first.';

/** The note for a project's debt, or null at zero. */
export function productDebtNoteOf(d: ProductDebt): string | null {
  return d.total === 0 ? null : `${LEAD}\nDebt ${d.total}: ${debtLine(d)}.`;
}

export interface DebtNoteDeps {
  read?: typeof readProductDebt;
  keep?: (sessionId: string, day: string) => Promise<void>;
  now?: () => Date;
}

/** The note this session is owed today, or null where it was handed one today, or the debt is zero. */
export async function productDebtNote(
  room: Pick<RoomRow, 'projectId'>,
  session: { id: string; metadata: unknown },
  deps: DebtNoteDeps = {},
): Promise<string | null> {
  const day = (deps.now ?? (() => new Date()))().toISOString().slice(0, 10);
  const told = (session.metadata as Record<string, unknown> | null)?.[DEBT_TOLD_KEY];
  if (told === day) return null;
  let note: string | null;
  try {
    note = productDebtNoteOf(await (deps.read ?? readProductDebt)(room.projectId));
  } catch (err) {
    // the turn goes on without the note: a count that failed hands nothing, and is logged, never silent
    logger.warn({ err, projectId: room.projectId }, 'support: the product debt read failed');
    return null;
  }
  if (note) {
    await (deps.keep ?? ((id, d) => mergeSessionMetadata(id, { [DEBT_TOLD_KEY]: d })))(
      session.id,
      day,
    );
  }
  return note;
}
