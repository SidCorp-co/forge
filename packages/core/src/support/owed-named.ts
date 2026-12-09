// What the project's driver is owed, as the acts it can be told to take (ISS-1590, ISS-1581,
// ISS-1717 criterion 7): ONE composition for the `system` read's `owes.waits` and for the
// `driver_idle` stall, so the stall counts exactly what `owes` names. A count with no name behind it
// leaves a room agent nothing to nudge, and a keep-moving case, the nudge itself, is never one of the
// acts it counts, or the stall would keep itself alive.

import { type CaseOwedRow, casesOwedMaster } from '../cases/index.js';
import { readMasterOwedNow } from '../masters/index.js';
import { isKeepMovingTitle } from './keep-moving-title.js';

type OwedRead = Awaited<ReturnType<typeof readMasterOwedNow>>;

export interface NamedOwed {
  work: OwedRead['work'];
  /** Every act the driver is owed that has a name: the release and item waits, then the cases that wait on it. */
  waits: ReadonlyArray<OwedRead['waits'][number] | { on: string; act: string }>;
  /** The cases waiting on the driver's seat, keep-moving ones included: the read's own counts. */
  cases: CaseOwedRow[];
}

export async function namedOwed(projectId: string, now: Date): Promise<NamedOwed> {
  const cases = await casesOwedMaster(projectId, now);
  const read = await readMasterOwedNow(projectId);
  const caseWaits = cases
    .filter((c) => c.why === 'waiting' && !isKeepMovingTitle(c.title))
    .map((c) => ({ on: c.id, act: 'answer the case that waits on the driver' }));
  return { work: read.work, waits: [...(read.waits ?? []), ...caseWaits], cases };
}
