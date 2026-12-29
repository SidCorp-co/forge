// The one-off for box credentials fenced before a bind re-fenced them (ISS-2361): each agent holding
// a live box credential has its derived credentials re-fenced from its bindings and memberships as
// they stand, so a project bound to a box before this fix is reached by the box's job panes with no
// re-bind and no re-login. Gated by its `backfill_markers` row; a holder it could not re-fence is
// reported and leaves the marker unset, so the next boot retries.

import { liveBoxCredentialHolders } from '../credentials/token-refence.js';
import { backfillMarkedIn, markBackfillIn } from '../db/backfill-markers.js';
import { db } from '../db/client.js';
import { refenceAgentCredentials } from './agent-fence.js';

export const BOX_FENCE_BACKFILL_KEY = 'box-credential-fence-from-bindings';

export interface BoxFenceBackfillReport {
  holders: number;
  refenced: number;
  refusals: { userId: string; reason: string }[];
}

export async function runBoxFenceBackfillOnce(): Promise<BoxFenceBackfillReport | null> {
  if (await db.transaction((tx) => backfillMarkedIn(tx, BOX_FENCE_BACKFILL_KEY))) return null;
  const holders = await db.transaction((tx) => liveBoxCredentialHolders(tx));
  const report: BoxFenceBackfillReport = { holders: holders.length, refenced: 0, refusals: [] };
  for (const userId of holders) {
    try {
      report.refenced += await db.transaction((tx) => refenceAgentCredentials(tx, userId));
    } catch (err) {
      report.refusals.push({ userId, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  if (report.refusals.length === 0) {
    await db.transaction((tx) => markBackfillIn(tx, BOX_FENCE_BACKFILL_KEY, report));
  }
  return report;
}
