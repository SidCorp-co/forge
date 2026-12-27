// A master that voices a room is handed its project's product debt (ISS-2325, REQ-117 BC-4), the count
// the room agent's note reads (`product-debt-read.ts`), for one UTC day at a time: the day is the owed
// item's identity (`masters/work-lines.ts`), so a pass says it once a day and not again that day.

import { logger } from '../lib/logger.js';
import { voicesARoom } from './master-voice.js';
import { debtLine } from './product-debt.js';
import { readProductDebt } from './product-debt-read.js';

export async function masterProductDebtOwed(
  projectId: string,
  now: Date = new Date(),
): Promise<{ day: string; total: number; figures: string }[]> {
  try {
    if (!(await voicesARoom(projectId))) return [];
    const debt = await readProductDebt(projectId);
    if (debt.total === 0) return [];
    return [{ day: now.toISOString().slice(0, 10), total: debt.total, figures: debtLine(debt) }];
  } catch (err) {
    // the rest of what the master is owed goes on: a count that failed hands nothing, and is logged
    logger.warn({ err, projectId }, 'support: the product debt read failed');
    return [];
  }
}
