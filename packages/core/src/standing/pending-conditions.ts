// The decisions still holding an open issue on a CONDITION (ISS-1538): a date `until` lapses by
// itself, a condition holds until somebody records it met or withdrawn (`issues/record-events/
// settle.ts`), so the standing read lists each one with when it was recorded, oldest first, and none
// rots unseen. It is read beside the standings, never as owed work: a decision that holds an item
// off the master's line stays off it (`master-owed.ts`, ISS-1282).

import type { ItemStanding } from '@forge/contracts/steward';
import { reasonedDecisionsOn } from '../issues/index.js';

export interface PendingCondition {
  issueId: string;
  key: string;
  /** The condition the decision holds under, as its `until` says it. */
  condition: string;
  why: string;
  /** When the decision was recorded, ISO 8601: its age is now minus this. */
  since: string;
  /** The decision's record id, which the settle door takes. */
  eventId: string;
}

/** Every pending condition decision on the open issues among these standings, oldest first. */
export async function pendingConditionsOf(
  standings: readonly ItemStanding[],
): Promise<PendingCondition[]> {
  const keys = new Map(
    standings.filter((s) => s.subject.kind === 'issue').map((s) => [s.subject.id, s.subject.key]),
  );
  const decided = await reasonedDecisionsOn([...keys.keys()]);
  return decided
    .flatMap((d) =>
      d.condition === null
        ? []
        : [
            {
              issueId: d.issueId,
              key: keys.get(d.issueId) ?? d.issueId,
              condition: d.condition,
              why: d.why,
              since: d.at.toISOString(),
              eventId: d.id,
            },
          ],
    )
    .sort((a, b) => a.since.localeCompare(b.since));
}
